"""Conservative association and joint, conflict-free candidate selection."""
from __future__ import annotations

import json
from collections import defaultdict

import numpy as np
from scipy.optimize import Bounds, LinearConstraint, milp
from scipy.sparse import lil_matrix, csr_matrix

from importers import key, owner_key, direction_key, fraction_key


def compatible(order, wagon):
    return key(order["kind"]) == key(wagon["kind"]) and owner_key(wagon["owner"]) in order["_owner_keys"]


def available(wagon, order, outstay_allowed):
    if not compatible(order, wagon) or key(wagon["state"]) != "исправный":
        return False
    if key(wagon["cargo"]) != "порож" and not (outstay_allowed and key(wagon["cargo"]) == "отстой"):
        return False
    # The report does not show authorization or movement history. Do not select
    # a wagon with an existing direction or at a restricted unloading point.
    if wagon["direction"] or "тим" in key(wagon["path"]):
        return False
    return True


def group_id(w):
    return json.dumps([key(w["direction"]), fraction_key(w["cargo"]), key(w["kind"])], ensure_ascii=False)


def _optimal(orders, candidates, remaining):
    """Solve lexicographically: explicit priorities, completed orders, coverage, age.
    All assignments refer to distinct wagon numbers; no approximate result is accepted.
    """
    if not orders:
        return {}
    if len(orders) == 1:
        oid = orders[0]["id"]
        return {oid: sorted(candidates[oid], key=lambda w:(-w["hours"],w["number"]))[:remaining[oid]]}
    edges = [(o["id"],w) for o in orders for w in candidates[o["id"]]]
    if not edges:
        return {o["id"]:[] for o in orders}
    ids = [o["id"] for o in orders]
    M = len(edges)
    n = M+len(ids)
    by_wagon, by_order = defaultdict(list), defaultdict(list)
    for i,(oid,w) in enumerate(edges):
        by_wagon[w["number"]].append(i)
        by_order[oid].append(i)
    A = lil_matrix((len(by_wagon)+2*len(ids), n), dtype=float)
    lo, hi = [], []
    r = 0
    for indices in by_wagon.values():
        A[r,indices] = 1
        lo.append(0); hi.append(1); r+=1
    for j,oid in enumerate(ids):
        A[r,by_order[oid]] = 1
        lo.append(0); hi.append(remaining[oid]); r+=1
        A[r,by_order[oid]] = 1
        A[r,M+j] = -remaining[oid]
        lo.append(0); hi.append(np.inf); r+=1
    constraints = [LinearConstraint(A.tocsr(), np.array(lo), np.array(hi))]
    binary = np.ones(n)
    bounds = Bounds(np.zeros(n), np.ones(n))
    solution = None

    def maximize(score):
        nonlocal solution
        if not np.any(score):
            return
        res = milp(-score, integrality=binary, bounds=bounds, constraints=constraints,
                   options={"time_limit":12.0,"mip_rel_gap":0.0})
        if res.status != 0 or res.x is None:
            raise ValueError("Не удалось точно рассчитать совместную подборку. Выберите меньше нарядов.")
        solution = np.rint(res.x).astype(int)
        optimum = int(np.dot(score, solution))
        constraints.append(LinearConstraint(csr_matrix(score.reshape(1,-1)), optimum, optimum))

    # Each explicitly marked rank has precedence over subsequent ranks.
    for rank in sorted({o.get("priority",4) for o in orders}):
        tier = {o["id"] for o in orders if o.get("priority",4)==rank}
        s = np.zeros(n)
        for j,oid in enumerate(ids):
            if oid in tier: s[M+j]=1
        maximize(s)
        s = np.zeros(n)
        for i,(oid,w) in enumerate(edges):
            if oid in tier: s[i]=1
        maximize(s)
        # Prefer better percentage completion on orders which remain partial.
        s = np.zeros(n)
        for i,(oid,w) in enumerate(edges):
            if oid in tier: s[i]=round(10000/remaining[oid])
        maximize(s)
    s = np.zeros(n)
    for i,(_,w) in enumerate(edges):
        s[i] = w["hours"]+1
    maximize(s)
    result = {oid:[] for oid in ids}
    for i,(oid,w) in enumerate(edges):
        if solution[i]:
            result[oid].append(w)
    for ws in result.values():
        ws.sort(key=lambda w:(-w["hours"],w["number"]))
    assert len({w["number"] for ws in result.values() for w in ws}) == sum(map(len,result.values()))
    return result


def make_plan(dispatch, report, selected=(), mappings=None, reviewed=None, holds=()):
    mappings, reviewed = mappings or {}, reviewed or {}
    orders = []
    issues = defaultdict(list)
    notices = defaultdict(list)
    for raw in dispatch["orders"]:
        order = dict(raw)
        oid = order["id"]
        if oid in reviewed:
            owner_names = reviewed[oid]
        else:
            owner_names = order["owners"]
        order["_owner_keys"] = {owner_key(x) for x in owner_names if owner_key(x)}
        if not order["_owner_keys"]:
            issues[oid].append("Не заданы допустимые собственники.")
        if order.get("complex") and oid not in reviewed:
            issues[oid].append("Сверьте составное поле собственников и индивидуальные ограничения.")
        if oid in holds:
            issues[oid].append("Ранее собранная группа исчезла из отчёта. Проверьте, актуален ли наряд.")
        orders.append(order)
    by_id = {o["id"]:o for o in orders}
    wagons = report["wagons"]
    groups = defaultdict(list)
    for w in wagons:
        if w["direction"] and key(w["cargo"]) not in ("порож","отстой") and key(w["state"])=="исправный":
            groups[group_id(w)].append(w)
    assigned = defaultdict(list)
    reviews = []
    for gid, ws in groups.items():
        dest, frac, kind = json.loads(gid)
        options = [o for o in orders if direction_key(o["destination"])==direction_key(dest)
                   and fraction_key(o["fraction"])==frac and key(o["kind"])==kind]
        if not options:
            continue
        compatible_by_order = {o["id"]:[w for w in ws if compatible(o,w)] for o in options}
        plausible = [o for o in options if compatible_by_order[o["id"]] or o.get("complex")]
        if not plausible:
            # Matching destination but no allowed owners: explicit review instead of credit.
            plausible = options
        ids = [o["id"] for o in plausible]
        chosen = mappings.get(gid)
        if chosen == "__ignore__":
            reviews.append({"id":gid,"direction":ws[0]["direction"],"fraction":ws[0]["cargo"],
                            "count":len(ws),"owners":sorted({w["owner"] for w in ws}),
                            "options":[{"id":o["id"],"eligible":len(compatible_by_order[o["id"]]),
                                        "quantity":o["quantity"]} for o in plausible],
                            "chosen":"__ignore__"})
            continue
        auto = (len(plausible)==1 and len(compatible_by_order[ids[0]])==len(ws)
                and len(ws)<=plausible[0]["quantity"] and not issues[ids[0]])
        if chosen not in ids and auto:
            chosen = ids[0]
        if chosen in ids:
            allowed = compatible_by_order[chosen]
            if allowed and len(assigned[chosen])+len(allowed)<=by_id[chosen]["quantity"]:
                assigned[chosen].extend(allowed)
                if len(allowed)!=len(ws):
                    notices[chosen].append("Часть сопоставленной группы не соответствует собственникам; не зачтена.")
            else:
                issues[chosen].append("Группа не соответствует собственникам или превышает объём наряда.")
        else:
            for oid in ids:
                issues[oid].append("Требуется сопоставление группы с нарядом.")
        if not auto or gid in mappings:
            reviews.append({"id":gid,"direction":ws[0]["direction"],"fraction":ws[0]["cargo"],
                            "count":len(ws),"owners":sorted({w["owner"] for w in ws}),
                            "options":[{"id":o["id"],"eligible":len(compatible_by_order[o["id"]]),
                                        "quantity":o["quantity"]} for o in plausible],
                            "chosen":chosen if chosen in ids else ""})
    remaining = {o["id"]:max(0,o["quantity"]-len(assigned[o["id"]])) for o in orders}
    candidates = {}
    for o in orders:
        oid = o["id"]
        candidates[oid] = sorted(
            [w for w in wagons if available(w,o,dispatch.get("outstay_allowed",False))],
            key=lambda w:(-w["hours"],w["number"]))
    # The list of selected orders is only a planning scenario, not a reservation.
    chosen_orders = [o for o in orders if o["id"] in selected and not issues[o["id"]] and remaining[o["id"]]]
    allocation = _optimal(chosen_orders, candidates, remaining)
    rows = []
    for o in orders:
        oid = o["id"]
        actual = len(assigned[oid])
        count = len(candidates[oid])
        proposed = (allocation.get(oid,[]) if oid in selected else
                    candidates[oid][:remaining[oid]] if not issues[oid] else [])
        possible = actual+len(proposed)
        if issues[oid]:
            state = "review"
        elif not remaining[oid]:
            state = "complete"
        elif possible==o["quantity"]:
            state = "possible"
        elif proposed:
            state = "partial"
        else:
            state = "short"
        rows.append({"id":oid,"assigned":actual,"available":count,"proposed":len(proposed),
                     "current_pct":round(100*actual/o["quantity"],1),
                     "possible_pct":None if issues[oid] else round(100*possible/o["quantity"],1),
                     "deficit":None if issues[oid] else max(0,o["quantity"]-possible),
                     "state":state,"issues":list(dict.fromkeys(issues[oid])),"notices":list(dict.fromkeys(notices[oid])),
                     "wagons":proposed if oid in selected else [],
                     "matching":candidates[oid] if oid in selected else []})
    return {"rows":rows,"reviews":reviews,
            "report_count":len(wagons),
            "empty_count":sum(key(w["cargo"])=="порож" and key(w["state"])=="исправный" and key(w["kind"])=="пв" for w in wagons),
            "outstay_count":sum(key(w["cargo"])=="отстой" and key(w["state"])=="исправный" and key(w["kind"])=="пв" for w in wagons)}

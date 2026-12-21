import unittest
from planner import make_plan, group_id


def order(id, qty, owners, destination="Пункт А", fraction="5-20", priority=4):
    return dict(id=id, request="12345678", order=id, kind="ПВ", destination=destination,
                fraction=fraction, quantity=qty, owners=owners, priority=priority, complex=False)


def wagon(num, owner, age, direction="", cargo="ПОРОЖ", state="Исправный", path="1"):
    return dict(number=f"{num:08}", owner=owner, kind="ПВ", state=state,
                hours=age, cargo=cargo, direction=direction, station="Станция", path=path)


def plan(orders, wagons, selected, **kw):
    allow=kw.pop("outstay_allowed",False)
    return make_plan({"orders":orders,"outstay_allowed":allow},{"wagons":wagons},selected,**kw)


class PlannerTests(unittest.TestCase):
    def test_longest_wait_and_strict_owner(self):
        r=plan([order("a",2,["Оператор А"])],
               [wagon(1,"Оператор А",10),wagon(2,"Оператор А",50),wagon(3,"Оператор А",100),
                wagon(4,"Оператор Б",2000),wagon(5,"Оператор А",3000,state="Брак"),
                wagon(6,"Оператор А",4000,direction="Пункт А")],["a"])["rows"][0]
        self.assertEqual([x["number"] for x in r["wagons"]],["00000003","00000002"])
        self.assertEqual(r["possible_pct"],100)

    def test_joint_selection_avoids_greedy_conflict(self):
        orders=[order("a",2,["А","Б"]),order("b",2,["А"])]
        wagons=[wagon(1,"А",100),wagon(2,"А",80),wagon(3,"Б",10),wagon(4,"Б",8)]
        r=plan(orders,wagons,["a","b"])["rows"]
        self.assertEqual([x["proposed"] for x in r],[2,2])
        self.assertEqual(len({w["number"] for x in r for w in x["wagons"]}),4)
        self.assertEqual({w["owner"] for w in r[0]["wagons"]},{"Б"})

    def test_full_before_partial(self):
        r=plan([order("a",3,["А"]),order("b",2,["А"])],
               [wagon(1,"А",9),wagon(2,"А",20)],["a","b"])["rows"]
        self.assertEqual([x["proposed"] for x in r],[0,2])

    def test_assigned_and_remaining(self):
        r=plan([order("a",3,["А"])],
               [wagon(1,"А",10,"Пункт А(1)","Щ5/20"),wagon(2,"А",100)],["a"])["rows"][0]
        self.assertEqual((r["assigned"],r["proposed"],r["deficit"]),(1,1,1))

    def test_ambiguous_groups_require_review(self):
        orders=[order("a",2,["А"]),order("b",2,["А"])]
        ws=[wagon(1,"А",10,"Пункт А(1)","Щ5/20"),wagon(2,"А",100)]
        r=plan(orders,ws,["a","b"])
        self.assertTrue(all(x["state"]=="review" for x in r["rows"]))
        r=plan(orders,ws,["a","b"],mappings={group_id(ws[0]):"a"})
        self.assertEqual(sum(x["assigned"] for x in r["rows"]),1)
        self.assertEqual(sum(x["proposed"] for x in r["rows"]),1)

    def test_outstay_explicit_and_unloading_excluded(self):
        orders=[order("a",3,["А"])]
        ws=[wagon(1,"А",10,cargo="ОТСТОЙ"),wagon(2,"А",100,path="ТИМ1"),wagon(3,"А",4)]
        self.assertEqual(plan(orders,ws,["a"])["rows"][0]["proposed"],1)
        self.assertEqual(plan(orders,ws,["a"],outstay_allowed=True)["rows"][0]["proposed"],2)

    def test_explicit_queue(self):
        orders=[order("first",3,["А"],priority=1),order("second",2,["А"],priority=2)]
        ws=[wagon(1,"А",20),wagon(2,"А",10)]
        self.assertEqual([x["proposed"] for x in plan(orders,ws,["first","second"])["rows"]],[2,0])

    def test_hold(self):
        r=plan([order("a",1,["А"])],[wagon(1,"А",100)],["a"],holds=["a"])["rows"][0]
        self.assertEqual(r["state"],"review")
        self.assertEqual(r["proposed"],0)

if __name__=="__main__":
    unittest.main()

"""Build the Pages tree and one self-contained HTML from the same sources."""
from pathlib import Path
import base64
import hashlib
import json
import os
import sys
import re
import shutil
import subprocess

ROOT = Path(__file__).resolve().parents[1]
DOCS = ROOT / "docs"
DIST = ROOT / "dist"
tests = sorted((ROOT / "tests-web").glob("*.test.mjs"))
if not tests:
    raise ValueError("No web tests found")
subprocess.run(["node", "--test", *map(str, tests)], check=True, cwd=ROOT,
               env={**os.environ, "PYTHON": sys.executable})
DIST.mkdir(exist_ok=True)
read = lambda path: (DOCS / path).read_text(encoding="utf-8")
html = read("index.html")
version = re.search(r'app\.js\?v=(\d+)"', html)[1]
OUT = DIST / f"wagon-planner-offline-v{version}.html"
if f"· v{version}</span>" not in html or f"style.css?v={version}" not in html:
    raise ValueError("Inconsistent version in index.html")
for path in sorted([*DOCS.glob("*.mjs"), DOCS / "app.js"]):
    for query in re.findall(r"\?v=(\d+)", read(path)):
        if query != version:
            raise ValueError(f"Inconsistent version in {path.name}")
    subprocess.run(["node", "--check", str(path)], check=True)
    for dependency in re.findall(r"'\./([^'?]+)(?:\?[^']*)?'", read(path)):
        if not (DOCS / dependency).is_file():
            raise ValueError(f"Missing dependency {dependency}")
if (DIST / "web").is_dir():
    shutil.rmtree(DIST / "web")
shutil.copytree(DOCS, DIST / "web")

# Compile only our own named imports. Each file retains its lexical scope.
# Refuse unsupported module syntax instead of silently publishing a broken file.
def bundle(entry):
    output = ["const modules=Object.create(null);"]
    done = set()

    def include(name):
        if name in done:
            return
        done.add(name)
        src = read(name)
        if name == "app.js":
            src = src.replace("import * as pdf from './vendor/pdf.mjs';", "const pdf=globalThis.__pdf;")
            src = re.sub(r"^pdf\.GlobalWorkerOptions\.workerSrc.*$", "", src, flags=re.M)
            src, count = re.subn(r"^const calculate=calculator\(.*$", "const calculate=calculator(localWorker);", src, flags=re.M)
            assert count == 1
        exports = re.findall(r"^export (?:async )?(?:function|const) (\w+)", src, re.M)

        def resolve(match):
            kind, names, dependency = match.groups()
            include(dependency)
            if kind == "export":
                exports.extend(f"{n}:modules['{dependency}'].{n}" for n in names.split(','))
                return ""
            return f"const {{{names}}}=modules['{dependency}'];"

        src = re.sub(r"^(import|export) \{([\w,]+)\} from '\./([\w.]+)(?:\?[^']*)?';", resolve, src, flags=re.M)
        src = re.sub(r"^export (?=(?:async )?(function|const) )", "", src, flags=re.M)
        if re.search(r"^\s*(?:import|export)\b|import\.meta", src, re.M):
            raise ValueError(f"Unsupported module declaration in {name}")
        output.append(f"modules['{name}']=(()=>{{\n{src}\nreturn {{{','.join(exports)}}};\n}})();")

    include(entry)
    return "\n".join(output)

worker = bundle("worker.mjs")
app = "const source=" + json.dumps(worker, ensure_ascii=False) + ";\n" + """
function localWorker(){
  const url=URL.createObjectURL(new Blob([source],{type:'text/javascript'}));
  try{return new Worker(url);}finally{URL.revokeObjectURL(url);}
}
""" + bundle("app.js") + "\ndocument.getElementById('offlineStartWarning').hidden=true;"
for code in (worker, app):
    subprocess.run(["node", "--input-type=module", "--check"], input=code, text=True, check=True)

scripts = [(None, read("vendor/sax.js")), ("module", read("vendor/pdf.worker.mjs")),
           ("module", read("vendor/pdf.mjs") + "\n;globalThis.__pdf={getDocument};"), ("module", app)]
scripts = [(kind, "\n"+code.rstrip()+"\n") for kind, code in scripts]
assert not any(re.search(r"</script", code, re.I) for _,code in scripts)
hashes = " ".join("'sha256-"+base64.b64encode(hashlib.sha256(code.encode()).digest()).decode()+"'" for _,code in scripts)
csp = ("default-src 'none'; script-src "+hashes+"; style-src 'unsafe-inline'; connect-src 'none'; "
       "worker-src blob:; img-src data: blob:; font-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'")
html,n=re.subn(r'<meta http-equiv="Content-Security-Policy" content="[^"]*">', '<meta http-equiv="Content-Security-Policy" content="'+csp+'">', html)
assert n==1
style=read("style.css")
assert not re.search(r"</style",style,re.I)
html,n=re.subn(r'<link rel="stylesheet" href="\./style\.css[^"]*">',lambda _: '<style>\n'+style+'\n</style>',html)
assert n==1
html=html.replace('<script src="./vendor/sax.js" defer></script>', '')
markup="\n".join(('<script'+(' type="module"' if kind else '')+'>'+code+'</script>') for kind,code in scripts)
html,n=re.subn(r'<script type="module" src="\./app\.js[^"]*"></script>',lambda _:markup,html)
assert n==1
html=html.replace("<title>Подбор вагонов</title>","<title>Подбор вагонов — локальная версия</title>",1)
html=html.replace("Обработка в браузере","Локально · без Интернета",1)
html=html.replace("<main>", '<main>\n<div id="offlineStartWarning" role="status">Запуск локальной версии. Если сообщение не исчезает, откройте файл в Chrome или Edge с разрешённым JavaScript.</div>',1)
licenses="\n".join(read(p) for p in ["vendor/THIRD_PARTY.md","vendor/LICENSE-pdfjs.txt","vendor/LICENSE-sax.md"])
assert not re.search(r"</script",licenses,re.I)
html=html.replace("</body>", '<script type="text/plain" id="third-party-licenses">\n'+licenses+'\n</script>\n</body>',1)
assert not re.search(r"<script[^>]+src=|<link[^>]+href=",html)
OUT.write_text(html,encoding="utf-8",newline="\n")
print(OUT, OUT.stat().st_size,"bytes")

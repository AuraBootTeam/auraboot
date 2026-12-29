from pathlib import Path
from bs4 import BeautifulSoup
import re,hashlib
dest=Path("sources");dest.mkdir(exist_ok=True)
with open('sources.tsv','w') as index:
 for i,p in enumerate(sorted(Path('.').glob('[A-Z]*html')),1):
  a=BeautifulSoup(p.read_bytes(),'html.parser').select_one('article')
  for t in a.select('a.headerlink,script,style'): t.decompose()
  for t in a.select('pre'): t.replace_with(t.get_text())
  name='M'+str(i)
  text='\n\n'.join(x.strip() for x in a.get_text().splitlines() if x.strip())
  print(name,p.stem,len(text))
  (dest/(name+'.md')).write_text(text)
  print(name,'https://www.klipper3d.org/zh/'+p.name,hashlib.sha256(p.read_bytes()).hexdigest(),hashlib.sha256(text.encode()).hexdigest(),sep='\t',file=index)

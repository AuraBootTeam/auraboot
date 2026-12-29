from bs4 import BeautifulSoup
import hashlib,pathlib
base='https://docs.espressif.com/projects/esp-hardware-design-guidelines/zh_CN/latest/esp32s3/'
pathlib.Path('sources').mkdir(exist_ok=True)
with open('sources.tsv','w') as f:
 for i,file in enumerate(['pcb-layout-design.html','schematic-checklist.html'],1):
  raw=pathlib.Path(file).read_bytes()
  main=BeautifulSoup(raw,'html.parser').select_one('div[role=main]')
  for x in main.select('.headerlink,script,style'): x.decompose()
  data='\n'.join(line.strip() for line in main.get_text().splitlines() if line.strip()).encode()
  pathlib.Path(f'sources/M{i}.md').write_bytes(data)
  print('M'+str(i),base+file,hashlib.sha256(raw).hexdigest(),hashlib.sha256(data).hexdigest(),sep='\t',file=f)

import os, json, uuid, sqlite3, base64, re
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional
import httpx
from fastapi import FastAPI, HTTPException
from fastapi.responses import StreamingResponse, Response
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

ROOT=Path(__file__).resolve().parent
DATA=Path(os.getenv('LISA_DATA_DIR',str(ROOT/'data'))); DATA.mkdir(parents=True,exist_ok=True)
DB=DATA/'lisa.sqlite3'; IMAGE_DIR=DATA/'images'; IMAGE_DIR.mkdir(exist_ok=True)
OR_KEY=os.getenv('OPENROUTER_API_KEY','').strip()
CHAT_MODEL=os.getenv('OPENROUTER_CHAT_MODEL','openai/gpt-4.1-mini')
IMAGE_MODEL=os.getenv('OPENROUTER_IMAGE_MODEL','google/gemini-3.1-flash-image')
OR_URL='https://openrouter.ai/api/v1'
app=FastAPI(title='Lisa AI backend',version='1.0.0')
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
@app.get('/')
def home():
    return FileResponse(ROOT / 'index.html')
app.add_middleware(CORSMiddleware,allow_origins=['*'],allow_methods=['*'],allow_headers=['*'])

def db():
 c=sqlite3.connect(DB); c.row_factory=sqlite3.Row; return c

def init_db():
 with db() as c:
  c.executescript('''CREATE TABLE IF NOT EXISTS chats(id TEXT PRIMARY KEY,title TEXT,messages TEXT,project_id TEXT,updated TEXT);
  CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY,name TEXT,instructions TEXT);
  CREATE TABLE IF NOT EXISTS settings(id INTEGER PRIMARY KEY CHECK(id=1),data TEXT);
  CREATE TABLE IF NOT EXISTS images(id TEXT PRIMARY KEY,prompt TEXT,created TEXT);''')
  c.execute("INSERT OR IGNORE INTO settings(id,data) VALUES(1,'{}')")
init_db()
def require_key():
 if not OR_KEY: raise HTTPException(503,'AI backend is not configured. Add OPENROUTER_API_KEY to the server environment.')
def headers():
 require_key(); return {'Authorization':f'Bearer {OR_KEY}','Content-Type':'application/json','X-OpenRouter-Title':'Lisa'}
class ChatBody(BaseModel):
 messages:list[dict]; project_id:Optional[str]=None; settings:dict={}
class ImageBody(BaseModel):
 prompt:str; aspect:str='1:1'; style:str='None'; safe:bool=True
@app.get('/api/health')
def health(): return {'ok':True,'configured':bool(OR_KEY),'chat_model':CHAT_MODEL,'image_model':IMAGE_MODEL}
@app.post('/api/chat')
async def chat(body:ChatBody):
 require_key(); system='You are Lisa, a helpful multilingual AI assistant. Answer the actual question directly, accurately and clearly. Reply in the language the user uses unless they request another language. Keep content age-appropriate.'
 if body.settings.get('safe',True): system+=' Do not provide dangerous instructions.'
 if body.settings.get('code'): system+=' When useful, provide complete fenced code examples.'
 if body.project_id:
  with db() as c:
   p=c.execute('SELECT instructions FROM projects WHERE id=?',(body.project_id,)).fetchone()
   if p and p['instructions']: system+='\nProject instructions: '+p['instructions'][:4000]
 messages=[{'role':'system','content':system}]
 for m in body.messages[-40:]:
  if m.get('role') in ('user','assistant') and isinstance(m.get('content'),str): messages.append({'role':m['role'],'content':m['content'][:20000]})
 async def events():
  try:
   async with httpx.AsyncClient(timeout=httpx.Timeout(120,connect=20)) as client:
    async with client.stream('POST',OR_URL+'/chat/completions',headers=headers(),json={'model':CHAT_MODEL,'messages':messages,'stream':True,'max_tokens':1800}) as r:
     if r.status_code>=400:
      detail=(await r.aread()).decode('utf-8','replace')[:1000]
      yield 'data: '+json.dumps({'error':f'OpenRouter error {r.status_code}: {detail}'})+'\n\n'; yield 'data: [DONE]\n\n'; return
     async for line in r.aiter_lines():
      if not line.startswith('data:'): continue
      raw=line[5:].strip()
      if raw=='[DONE]': break
      try:
       chunk=json.loads(raw); delta=chunk.get('choices',[{}])[0].get('delta',{}).get('content','')
       if isinstance(delta,str) and delta: yield 'data: '+json.dumps({'t':delta},ensure_ascii=False)+'\n\n'
      except Exception: pass
  except Exception as e: yield 'data: '+json.dumps({'error':f'AI connection failed: {str(e)[:250]}'})+'\n\n'
  yield 'data: [DONE]\n\n'
 return StreamingResponse(events(),media_type='text/event-stream',headers={'Cache-Control':'no-cache','X-Accel-Buffering':'no'})
@app.post('/api/images')
async def create_image(body:ImageBody):
 require_key(); prompt=body.prompt.strip()
 if not prompt or len(prompt)>4000: raise HTTPException(400,'Enter a prompt up to 4,000 characters.')
 aspect=body.aspect if body.aspect in {'1:1','3:4','16:9','9:16'} else '1:1'
 style='' if body.style.lower()=='none' else ', '+body.style+' style'
 safety=' Keep the image family-friendly and non-graphic.' if body.safe else ''
 payload={'model':IMAGE_MODEL,'prompt':prompt+style+safety,'aspect_ratio':aspect,'response_format':'b64_json'}
 async with httpx.AsyncClient(timeout=httpx.Timeout(180,connect=20)) as client: r=await client.post(OR_URL+'/images',headers=headers(),json=payload)
 if r.status_code>=400:
  try: detail=r.json().get('error',{}).get('message') or r.text[:900]
  except Exception: detail=r.text[:900]
  raise HTTPException(r.status_code,'Image provider error: '+detail)
 data=r.json().get('data') or []
 if not data: raise HTTPException(502,'Image provider returned no image.')
 item=data[0]
 if item.get('b64_json'):
  try: image_bytes=base64.b64decode(item['b64_json'])
  except Exception: raise HTTPException(502,'Image response was invalid.')
 elif item.get('url'):
  async with httpx.AsyncClient(timeout=60) as client:
   dl=await client.get(item['url']); dl.raise_for_status(); image_bytes=dl.content
 else: raise HTTPException(502,'No image data returned. Try a different image model.')
 iid=uuid.uuid4().hex; (IMAGE_DIR/f'{iid}.png').write_bytes(image_bytes)
 with db() as c: c.execute('INSERT INTO images VALUES(?,?,?)',(iid,prompt,datetime.now(timezone.utc).isoformat()))
 return {'id':iid,'prompt':prompt}
@app.get('/api/images')
def list_images():
 with db() as c: rows=c.execute('SELECT id,prompt,created FROM images ORDER BY created DESC').fetchall()
 return [dict(x) for x in rows]
@app.get('/api/images/{iid}.png')
def get_image(iid:str):
 p=IMAGE_DIR/f'{iid}.png'
 if not re.fullmatch(r'[a-f0-9]{32}',iid) or not p.exists(): raise HTTPException(404,'Image not found')
 return Response(p.read_bytes(),media_type='image/png')
@app.delete('/api/images/{iid}')
def delete_image(iid:str):
 with db() as c: c.execute('DELETE FROM images WHERE id=?',(iid,))
 (IMAGE_DIR/f'{iid}.png').unlink(missing_ok=True); return {'ok':True}
@app.delete('/api/images')
def clear_images():
 with db() as c: c.execute('DELETE FROM images')
 for p in IMAGE_DIR.glob('*.png'): p.unlink(missing_ok=True)
 return {'ok':True}
@app.get('/api/chats')
def list_chats():
 with db() as c: rows=c.execute('SELECT id,title,project_id,updated,messages FROM chats ORDER BY updated DESC').fetchall()
 return [{'id':r['id'],'title':r['title'] or 'New chat','project_id':r['project_id'],'updated':r['updated'],'count':len(json.loads(r['messages'] or '[]'))} for r in rows]
@app.post('/api/chats')
def save_chat(x:dict):
 msgs=x.get('messages') or []
 if not msgs: raise HTTPException(400,'No messages to save')
 cid=x.get('id') or uuid.uuid4().hex; updated=datetime.now(timezone.utc).isoformat()
 with db() as c: c.execute('INSERT INTO chats VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,messages=excluded.messages,project_id=excluded.project_id,updated=excluded.updated',(cid,(x.get('title') or 'New chat')[:100],json.dumps(msgs,ensure_ascii=False),x.get('project_id'),updated))
 return {'id':cid}
@app.get('/api/chats/{cid}')
def get_chat(cid:str):
 with db() as c: r=c.execute('SELECT * FROM chats WHERE id=?',(cid,)).fetchone()
 if not r: raise HTTPException(404,'Chat not found')
 return {'id':r['id'],'title':r['title'],'messages':json.loads(r['messages']),'project_id':r['project_id']}
@app.delete('/api/chats/{cid}')
def delete_chat(cid:str):
 with db() as c: c.execute('DELETE FROM chats WHERE id=?',(cid,))
 return {'ok':True}
@app.delete('/api/chats')
def clear_chats():
 with db() as c: c.execute('DELETE FROM chats')
 return {'ok':True}
@app.get('/api/settings')
def get_settings():
 with db() as c: r=c.execute('SELECT data FROM settings WHERE id=1').fetchone()
 return json.loads(r['data'] or '{}')
@app.put('/api/settings')
def put_settings(x:dict):
 with db() as c: c.execute('UPDATE settings SET data=? WHERE id=1',(json.dumps(x),))
 return {'ok':True}
@app.get('/api/projects')
def list_projects():
 with db() as c: rows=c.execute('SELECT p.*,COUNT(ch.id) n FROM projects p LEFT JOIN chats ch ON ch.project_id=p.id GROUP BY p.id').fetchall()
 return [dict(x) for x in rows]
@app.post('/api/projects')
def save_project(x:dict):
 pid=x.get('id') or uuid.uuid4().hex
 with db() as c: c.execute('INSERT INTO projects VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,instructions=excluded.instructions',(pid,(x.get('name') or 'Project')[:100],(x.get('instructions') or '')[:4000]))
 return {'id':pid}
@app.delete('/api/projects/{pid}')
def delete_project(pid:str):
 with db() as c: c.execute('DELETE FROM projects WHERE id=?',(pid,))
 return {'ok':True}
@app.get('/api/storage')
def storage():
 with db() as c:
  chats=c.execute('SELECT COUNT(*) n FROM chats').fetchone()['n']; projects=c.execute('SELECT COUNT(*) n FROM projects').fetchone()['n']; images=c.execute('SELECT COUNT(*) n FROM images').fetchone()['n']; cb=c.execute('SELECT COALESCE(SUM(LENGTH(messages)),0) n FROM chats').fetchone()['n']
 ib=sum(p.stat().st_size for p in IMAGE_DIR.glob('*.png'))
 return {'chats':chats,'projects':projects,'images':images,'chat_bytes':cb,'image_bytes':ib}
    app.mount("/", StaticFiles(directory=str(ROOT), html=True), name="website")

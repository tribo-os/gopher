"""Execução local independente. A Loja carrega somente o router do pacote."""
import os
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

ROOT = Path(__file__).resolve().parent
os.environ.setdefault('TRIBO_GOPHER_DATA', str(ROOT / '.gopher-data'))
os.environ.setdefault('TRIBO_GOPHER_PUBLICATION', str(ROOT / 'gopher_root'))
os.environ.setdefault('TRIBO_GOPHER_STANDALONE', '1')

from servidor.gopher import router

app = FastAPI(title='Gopher Studio')
app.add_middleware(TrustedHostMiddleware, allowed_hosts=['localhost', '127.0.0.1', '[::1]'])
app.include_router(router, prefix='/api')
monaco = ROOT / 'static/monaco/min/vs'
if monaco.is_dir():
    app.mount('/vendor/vs', StaticFiles(directory=monaco))

@app.middleware('http')
async def local_changes(request: Request, call_next):
    if request.method in {'POST', 'DELETE'} and request.headers.get('origin') != str(request.base_url).rstrip('/'):
        from fastapi.responses import JSONResponse
        return JSONResponse({'detail': 'Abra o aplicativo pela interface local.'}, status_code=403)
    return await call_next(request)


@app.get('/{file:path}', include_in_schema=False)
def frontend(file=''):
    file = file or 'index.html'
    if file not in {'index.html', 'studio.js', 'markdown.js', 'studio.css', 'icon.svg'}:
        raise HTTPException(404)
    return FileResponse(ROOT / file)

if __name__ == '__main__':
    import uvicorn
    uvicorn.run(app, host='127.0.0.1', port=8000)

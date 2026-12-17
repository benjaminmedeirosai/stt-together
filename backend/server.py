"""Loopback frontend, Apple Speech and example storage."""
from streaming import Sessions
import time
import os
import secrets
import subprocess
import tempfile
import io
import wave
import uuid
import re
import argparse
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

root = Path(__file__).resolve().parents[1]
speech = root / '.build' / 'speech'
worker = threading.Lock()
site = root / "docs"
types = {'html': 'text/html', 'js': 'text/javascript', 'css': 'text/css'}

class Handler(BaseHTTPRequestHandler):
    def log_request(self, *args):
        if not prefix:
            super().log_request(*args)

    def parse_request(self):
        if not super().parse_request():
            return False
        if prefix:
            if not self.local() or not self.path.startswith(prefix+'/'):
                self.send_error(404)
                return False
            self.path = self.path[len(prefix):]
        return True

    def send_body(self, body, mime='application/json'):
        size = len(body)
        requested = self.headers.get('Range') if mime == 'audio/wav' else None
        if requested:
            bounds = re.fullmatch(r'bytes=([0-9]{0,12})-([0-9]{0,12})', requested)
            if not bounds or not any(bounds.groups()):
                return self.send_error(416)
            left, right = bounds.groups()
            start = int(left) if left else max(0, size-int(right))
            end = min(int(right), size-1) if left and right else size-1
            if not 0 <= start <= end < size:
                return self.send_error(416)
            body = body[start:end+1]
            self.send_response(206)
            self.send_header('Content-Range', f'bytes {start}-{end}/{size}')
        else:
            self.send_response(200)
        if mime == 'audio/wav':
            self.send_header('Accept-Ranges', 'bytes')
        else:
            mime += '; charset=utf-8'
        self.send_header('Content-Type', mime)
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def local(self):
        return self.client_address[0] == '127.0.0.1' and self.headers.get('Host') in (
            f'127.0.0.1:{args.port}', f'localhost:{args.port}')

    def reply(self, **data):
        self.send_body(json.dumps(data).encode())

    def audio(self):
        if not self.local() or self.headers.get('X-Together') != 'audio':
            return self.send_error(403)
        try:
            size = int(self.headers.get('Content-Length', '0'))
            if not 44 < size <= 2_000_000:
                raise ValueError
            data = self.rfile.read(size)
            with wave.open(io.BytesIO(data)) as wav:
                if (wav.getnchannels(), wav.getframerate(), wav.getsampwidth()) != (1,16000,2):
                    raise ValueError
                if wav.getnframes()*2 != size-44:
                    raise ValueError
            if self.path == '/examples':
                sentence = bytes.fromhex(self.headers.get('X-Sentence','')).decode().strip()
                speaker = bytes.fromhex(self.headers.get('X-Speaker','')).decode().strip()
                if len(sentence) > 5000 or len(speaker) > 80:
                    raise ValueError
                info = json.loads(bytes.fromhex(self.headers.get('X-Recording','7b7d')))
                if not isinstance(info,dict):
                    raise ValueError
                info.update(speaker=speaker,durationMs=(size-44)//32)
                folder = recordings / uuid.uuid4().hex[:16]
                folder.mkdir(parents=True)
                (folder / 'audio.wav').write_bytes(data)
                (folder / 'reference.txt').write_text(sentence + '\n', encoding='utf8')
                (folder / 'details.json').write_text(json.dumps(info), encoding='utf8')
                return self.reply(folder=str(folder.name), id=folder.name)
            with worker, tempfile.NamedTemporaryFile(suffix='.wav') as clip:
                clip.write(data)
                clip.flush()
                started = time.monotonic()
                timed = self.headers.get('X-Word-Times') == '1'
                command = [speech, clip.name] + (['--timed-file'] if timed else [])
                result = subprocess.run(command, check=True, timeout=30,
                                        capture_output=True, text=True)
                elapsed = round(1000*(time.monotonic()-started),2)
            output = json.loads(result.stdout) if timed else {'text': result.stdout}
            output['text'] = ' '.join(output['text'].split())
            self.reply(**output,processMs=elapsed)
        except (ValueError, wave.Error, EOFError):
            self.send_error(400)
        except (OSError, subprocess.SubprocessError):
            self.send_error(503)

    def example_path(self):
        if not self.local() or not re.fullmatch(r'/examples/[a-f0-9]{16}', self.path.split('?')[0]):
            return None
        folder = recordings / self.path.split('?')[0].split('/')[-1]
        if folder.is_symlink() or not folder.is_dir():
            return None
        if any((folder / name).is_symlink() for name in ('audio.wav','reference.txt','details.json','trace.json')):
            return None
        return folder

    def do_PATCH(self):
        folder = self.example_path()
        if not folder or self.headers.get('X-Together') != 'audio':
            return self.send_error(403)
        try:
            size = int(self.headers.get('Content-Length','0'))
            if not 0 < size <= 4000000:
                raise ValueError
            data = json.loads(self.rfile.read(size))
            if 'sentence' in data:
                sentence = data['sentence']
                if not isinstance(sentence,str) or len(sentence) > 5000:
                    raise ValueError
                target = folder / 'reference.txt'
                content = sentence.strip() + chr(10)
            else:
                target = folder / 'details.json'
                info = json.loads(target.read_text()) if target.exists() else {}
                info['transcript'] = str(data['transcript'])[:10000]
                for key in ('firstMs','finalMs','fallback','processMs'):
                    info[key] = data.get(key)
                if isinstance(data.get('trace'),dict):
                    trace = data['trace']
                    (folder / 'trace.json').write_text(json.dumps(trace), encoding='utf8')
                    info['chunks'] = len(trace.get('chunks',[]))
                    info['revisions'] = len(trace.get('revisions',[]))
                    info['finishMs'] = trace.get('finishMs')
                content = json.dumps(info)
            with tempfile.NamedTemporaryFile(dir=folder,delete=False) as tmp:
                tmp.write(content.encode())
            Path(tmp.name).replace(target)
            self.reply(saved=True)
        except (OSError,KeyError,TypeError,ValueError):
            self.send_error(400)

    def do_DELETE(self):
        folder = self.example_path()
        if not folder or self.headers.get('X-Together') != 'audio':
            return self.send_error(403)
        try:
            # Delete only the two files the recorder owns.
            if {item.name for item in folder.iterdir()} - {'audio.wav','reference.txt','details.json','trace.json'}:
                return self.send_error(409)
            (folder / 'trace.json').unlink(missing_ok=True)
            (folder / 'details.json').unlink(missing_ok=True)
            (folder / 'audio.wav').unlink()
            (folder / 'reference.txt').unlink()
            folder.rmdir()
            self.reply(deleted=True)
        except OSError:
            self.send_error(500)

    def do_GET(self):
        path = self.path.split('?')[0]
        if path == '/examples' and self.local():
            items = []
            for folder in (recordings).glob('*'):
                if not re.fullmatch('[a-f0-9]{16}',folder.name) or folder.is_symlink():
                    continue
                audio, reference = folder / 'audio.wav', folder / 'reference.txt'
                if audio.is_symlink() or reference.is_symlink():
                    continue
                try:
                    details = folder / 'details.json'
                    info = json.loads(details.read_text()) if details.is_file() and not details.is_symlink() else {}
                    stat = audio.stat()
                    info.setdefault('durationMs', (stat.st_size-44)//32)
                    items.append(dict(id=folder.name, time=info.get('startedAt',stat.st_mtime*1000)/1000, info=info,
                                      sentence=reference.read_text(encoding='utf8').strip()))
                except (OSError, ValueError):
                    continue
            return self.reply(items=sorted(items, key=lambda item: -item['time']))
        if path.startswith('/examples/'):
            folder = self.example_path()
            if not folder:
                return self.send_error(404)
            if self.path.endswith('?trace'):
                trace = folder / 'trace.json'
                if not trace.is_file():
                    return self.send_error(404)
                return self.send_body(trace.read_bytes())
            return self.send_body((folder/'audio.wav').read_bytes(), 'audio/wav')
        if path == '/host.js' and prefix:
            return self.send_body((root/'companion'/'host.js').read_bytes(), types['js'])
        if path == '/config':
            return self.reply(local=self.local(), apple=self.local() and speech.is_file(),
                              public_url=args.public_url)
        if path == '/':
            path = '/index.html'
        if path not in ('/index.html','/style.css','/app.js','/capture.js','/gate.js','/room.js','/history.js','/speech.js','/peerjs.min.js','/qrcode.js'):
            return self.send_error(404)
        self.send_body((site / path[1:]).read_bytes(), types[path.split('.')[-1]])

    def do_POST(self):
        if self.path.startswith('/stream/'):
            if not self.local() or self.headers.get('X-Together') != 'audio':
                return self.send_error(403)
            try:
                key = self.path[8:]
                size = int(self.headers.get('Content-Length','0'))
                offset = int(self.headers.get('X-Offset','0'))
                final = self.headers.get('X-Final') == '1'
                if not re.fullmatch('[a-f0-9-]{36}',key) or not 0 <= size <= 64000 or size%2:
                    raise ValueError
                result = sessions.push(key,offset,self.rfile.read(size),final,self.headers.get('X-Word-Times')=='1')
                return self.reply(**result)
            except (ValueError, OSError, subprocess.SubprocessError):
                return self.send_error(503)
        if self.path in ('/transcribe', '/examples'):
            return self.audio()
        self.send_error(404)

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--port', type=int, default=8081)
    parser.add_argument('--public-url', default='https://benjaminmedeirosai.github.io/stt-together/', help='Published HTTPS frontend URL used for phone invites')
    parser.add_argument('--companion', action='store_true')
    args = parser.parse_args()
    prefix = '/'+secrets.token_hex(24) if args.companion else ''
    recordings = Path(os.environ.get('TOGETHER_RECORDINGS',root/'assets'))
    recordings.mkdir(exist_ok=True,parents=True)
    sessions = Sessions(speech)
    server = ThreadingHTTPServer(('127.0.0.1', args.port), Handler)
    args.port = server.server_port
    if args.companion:
        # A stable, separate origin keeps preview browser keys across launches.
        class Preview(Handler):
            def parse_request(self):
                if not BaseHTTPRequestHandler.parse_request(self):
                    return False
                path = self.path.split('?')[0]
                if self.command != 'GET' or not (path == '/' or path in {
                        '/'+p.name for p in site.iterdir() if p.suffix in ('.html','.css','.js')}):
                    self.send_error(404)
                    return False
                return True
        try:
            preview = ThreadingHTTPServer(('127.0.0.1',8082), Preview)
        except OSError:
            preview = ThreadingHTTPServer(('127.0.0.1',0), Preview)
        threading.Thread(target=preview.serve_forever, daemon=True).start()
        parent = os.getppid()
        def watch_parent():
            while os.getppid() == parent:
                time.sleep(2)
            server.shutdown()
        threading.Thread(target=watch_parent, daemon=True).start()
    address = f'http://127.0.0.1:{args.port}{prefix}/'
    print(address + (f' http://127.0.0.1:{preview.server_port}/' if args.companion else ''),flush=True)
    server.serve_forever()

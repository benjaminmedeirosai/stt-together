"""Bounded, short-lived Apple Speech sessions. Each request appends new PCM."""
import json
import subprocess
import threading
import time

class Session:
    def __init__(self, executable, timed=False):
        self.started = time.monotonic()
        self.revisions = []
        self.chunks = []
        self.proc = subprocess.Popen([executable, '--stream'] + (['--timed'] if timed else []), stdin=subprocess.PIPE,
                                     stdout=subprocess.PIPE)
        self.lock = threading.Lock()
        self.latest = {'text': ''}
        self.size = 0
        self.last = time.monotonic()
        self.reader = threading.Thread(target=self.read, daemon=True)
        self.reader.start()

    def elapsed(self):
        return round((time.monotonic() - self.started)*1000, 2)

    def read(self):
        with self.proc.stdout as lines:
            for line in lines:
                result = json.loads(line)
                # Also support a previously compiled text-only helper.
                if isinstance(result, str):
                    result = {'text': result}
                result['atMs'] = self.elapsed()
                self.revisions.append(result)
                self.latest = dict(text=result['text'],ranges=result.pop('ranges',None))

    def close(self):
        if self.proc.poll() is None:
            self.proc.kill()
        self.proc.wait()
        try:
            self.proc.stdin.close()
        except BrokenPipeError:
            pass
        self.reader.join()

    def append(self, data, final):
        self.last = time.monotonic()
        offset = self.size
        self.size += len(data)
        if self.size > 1920000:
            raise ValueError
        if data:
            chunk = dict(startMs=offset//32, endMs=self.size//32, atMs=self.elapsed())
            self.chunks.append(chunk)
            self.proc.stdin.write(data)
            self.proc.stdin.flush()
            chunk['writeMs'] = round(self.elapsed()-chunk['atMs'], 2)
        if final:
            finish = self.elapsed()
            self.proc.stdin.close()
            if self.proc.wait(timeout=20):
                raise OSError('Speech failed')
            self.reader.join()
            return dict(**self.latest, trace=dict(chunks=self.chunks, revisions=self.revisions,
                        finishMs=round(self.elapsed()-finish,2), sessionMs=self.elapsed()))
        return self.latest

class Sessions:
    def __init__(self, executable):
        self.executable = executable
        self.active = {}
        self.lock = threading.Lock()
        threading.Thread(target=self.reap, daemon=True).start()

    def reap(self):
        while True:
            time.sleep(5)
            with self.lock:
                expired = [self.active.pop(key) for key, item in list(self.active.items())
                           if time.monotonic()-item.last > 30]
            for item in expired:
                item.close()

    def push(self, key, offset, data, final, timed=False):
        with self.lock:
            item = self.active.get(key)
            if item is None:
                if offset or len(self.active) >= 10:
                    raise ValueError
                item = self.active[key] = Session(self.executable,timed)
        with item.lock:
            try:
                if offset != item.size:
                    raise ValueError
                return item.append(data, final)
            except Exception:
                final = True
                raise
            finally:
                if final:
                    with self.lock:
                        self.active.pop(key, None)
                    item.close()

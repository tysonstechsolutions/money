"""The clip maker. Runs entirely on this computer.

  clipper.py check
  clipper.py download   URL FOLDER
  clipper.py transcribe FOLDER MODEL MODEL_DIR LANGUAGE
  clipper.py render     SPEC.json

It prints one JSON object per line: {"progress": 0-100}, then {"result": ...} or {"error": "..."}.
"""
import json
import os
import re
import shutil
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
OUT_W, OUT_H, FPS = 1080, 1920, 30


def say(**kw):
    print(json.dumps(kw), flush=True)


def ffmpeg():
    import imageio_ffmpeg

    return imageio_ffmpeg.get_ffmpeg_exe()


def source_file(folder):
    for name in sorted(os.listdir(folder)):
        if name.startswith("source.") and not name.endswith((".part", ".ytdl")):
            return os.path.join(folder, name)
    raise RuntimeError("The source video is missing.")


def probe(path):
    """Width, height, seconds and whether there is sound (ffprobe isn't bundled, so read ffmpeg's text)."""
    text = subprocess.run([ffmpeg(), "-hide_banner", "-i", path], capture_output=True, text=True, errors="replace").stderr
    size = re.search(r"Stream #.*Video:.*?[ ,](\d{2,5})x(\d{2,5})", text)
    dur = re.search(r"Duration: (\d+):(\d+):([\d.]+)", text)
    if not size or not dur:
        raise RuntimeError("That file isn't a video this app can read.")
    w, h = int(size[1]), int(size[2])
    turn = re.search(r"rotation of (-?[\d.]+)", text)
    if turn and round(abs(float(turn[1]))) % 180 == 90:
        w, h = h, w
    seconds = int(dur[1]) * 3600 + int(dur[2]) * 60 + float(dur[3])
    return w, h, seconds, bool(re.search(r"Stream #.*Audio:", text))


# ---------------------------------------------------------------- download


def download(url, folder):
    import yt_dlp

    def hook(d):
        total = d.get("total_bytes") or d.get("total_bytes_estimate")
        if d["status"] == "downloading" and total:
            say(progress=round(100 * d["downloaded_bytes"] / total))

    options = {
        "format": "bv*[height<=1080][vcodec^=avc1]+ba[ext=m4a]/bv*[height<=1080]+ba/b[height<=1080]/b",
        "merge_output_format": "mp4",
        "outtmpl": os.path.join(folder, "source.%(ext)s"),
        "ffmpeg_location": ffmpeg(),
        "js_runtimes": {"node": {}},
        "noplaylist": True,
        "quiet": True,
        "no_warnings": True,
        "noprogress": True,
        "progress_hooks": [hook],
    }
    try:
        with yt_dlp.YoutubeDL(options) as y:
            y.download([url])
    except yt_dlp.utils.DownloadError as err:
        message = re.sub(r"\x1b\[[\d;]*m", "", str(err)).replace("ERROR: ", "")
        raise RuntimeError(f"The download failed. {message[:300]}")
    return {"seconds": probe(source_file(folder))[2]}


# -------------------------------------------------------------- transcribe


def make_lines(words):
    """Groups words into numbered sentences, which is what Claude picks from."""
    lines, start = [], 0
    for i, (text, _, end) in enumerate(words):
        last = i == len(words) - 1
        pause = 0 if last else words[i + 1][1] - end
        size = i - start + 1
        if last or re.search(r"[.!?…]$", text) or pause > 0.8 or (size >= 25 and pause > 0.15) or size >= 40:
            chunk = words[start : i + 1]
            lines.append({"from": start, "to": i, "start": chunk[0][1], "end": end, "text": " ".join(w[0] for w in chunk)})
            start = i + 1
    return lines


def transcribe(folder, model, model_dir, language):
    os.environ.setdefault("HF_HUB_DISABLE_XET", "1")  # the plain download route works on more networks
    import numpy as np
    from faster_whisper import WhisperModel

    source = source_file(folder)
    if not probe(source)[3]:
        raise RuntimeError("This video has no sound, so there is nothing to find clips in.")
    engine = WhisperModel(model, device="cpu", compute_type="int8", download_root=model_dir)
    raw = subprocess.run([ffmpeg(), "-v", "error", "-i", source, "-vn", "-ac", "1", "-ar", "16000", "-f", "s16le", "-"],
                         capture_output=True, check=True).stdout
    audio = np.frombuffer(raw, np.int16).astype(np.float32) / 32768
    segments, info = engine.transcribe(audio, language=language or None, word_timestamps=True, vad_filter=True, beam_size=1)
    words = []
    for seg in segments:
        words += [[w.word.strip(), round(float(w.start), 2), round(float(w.end), 2)] for w in seg.words if w.word.strip()]
        say(progress=min(99, round(100 * seg.end / max(1, info.duration))))
    if len(words) < 30:
        raise RuntimeError("There isn't enough talking in this video to make clips.")
    result = {"language": info.language, "duration": info.duration, "words": words, "lines": make_lines(words)}
    tmp = os.path.join(folder, "transcript.tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False)
    os.replace(tmp, os.path.join(folder, "transcript.json"))
    return {"words": len(words), "language": info.language}


# ------------------------------------------------------------------ framing


def frames(path, start, seconds, w, h):
    import numpy as np

    cmd = [ffmpeg(), "-v", "error", "-ss", f"{start:.3f}", "-t", f"{seconds:.3f}", "-i", path, "-an", "-sn",
           "-vf", f"fps={FPS},scale={w}:{h}", "-f", "rawvideo", "-pix_fmt", "bgr24", "-"]
    p = subprocess.Popen(cmd, stdout=subprocess.PIPE, bufsize=w * h * 3)
    try:
        while True:
            raw = p.stdout.read(w * h * 3)
            if len(raw) < w * h * 3:
                return
            yield np.frombuffer(raw, np.uint8).reshape(h, w, 3)
    finally:
        p.stdout.close()
        p.kill()
        p.wait()


def analyse(path, start, seconds, src_w, src_h):
    """Finds camera cuts, and where the faces are (as fractions of the frame)."""
    import cv2
    import numpy as np

    w = 640
    h = max(2, round(src_h * w / src_w / 2) * 2)
    detector = cv2.FaceDetectorYN.create(os.path.join(HERE, "yunet.onnx"), "", (w, h), 0.7)
    cuts, samples, before, n = [0], [], None, 0
    usual = 0.0  # how much of the picture normally changes from one frame to the next
    for n, frame in enumerate(frames(path, start, seconds, w, h), 1):
        i = n - 1
        tiny = cv2.resize(cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY), (64, 36), interpolation=cv2.INTER_AREA).astype(np.int16)
        if before is not None:
            changed = float((np.abs(tiny - before) > 20).mean())
            if changed > 0.12 and changed > 3 * usual and i - cuts[-1] >= 12:
                cuts.append(i)
            else:
                usual = 0.8 * usual + 0.2 * changed
        before = tiny
        if i % 8 == 0 or i == cuts[-1]:
            found = detector.detect(frame)[1]
            faces = [] if found is None else [
                ((f[0] + f[2] / 2) / w, (f[1] + f[3] / 2) / h, f[3] / h) for f in found if f[3] / h > 0.06
            ]
            samples.append((i, faces))
    return cuts, samples, n


def plan_shot(samples, first, last, crop_frac):
    """Picks a layout for one shot: follow a face, stack two people, or show the whole frame."""
    import numpy as np

    with_faces = [(i, f) for i, f in samples if f]
    if not with_faces or len(with_faces) < 0.3 * len(samples):
        return {"kind": "fit"}

    groups = []
    for i, faces in with_faces:
        for face in ((*f, i) for f in faces):
            g = next((g for g in groups if abs(np.median([x[0] for x in g]) - face[0]) < 0.12), None)
            if g is None:
                groups.append([face])
            else:
                g.append(face)
    strong = [g for g in groups if len(g) >= 0.5 * len(with_faces)]
    strong.sort(key=lambda g: -len(g) * np.median([f[2] for f in g]))
    if len(strong) >= 2:
        a, b = (np.median(np.array(g)[:, :3], axis=0) for g in strong[:2])
        together = {x[3] for x in strong[0]} & {x[3] for x in strong[1]}
        if len(together) >= 0.6 * len(with_faces) and abs(a[0] - b[0]) > crop_frac * 0.8 and min(a[2], b[2]) > 0.55 * max(a[2], b[2]):
            left, right = sorted((a, b), key=lambda f: f[0])
            return {"kind": "split", "faces": [left.tolist(), right.tolist()]}

    # Follow the biggest face, staying near the last position so it doesn't jump between people.
    xs, ts, at = [], [], None
    for i, faces in with_faces:
        best = max(faces, key=lambda f: f[2] - (abs(f[0] - at) * 0.6 if at is not None else 0))
        at = best[0]
        xs.append(at)
        ts.append(i)
    xs = np.array(xs)
    if np.percentile(xs, 90) - np.percentile(xs, 10) < crop_frac * 0.35:
        return {"kind": "crop", "x": np.full(last - first, np.median(xs))}
    path = np.interp(np.arange(first, last), ts, xs)
    k = np.hanning(2 * FPS + 1)
    pad = np.pad(path, FPS, mode="edge")
    return {"kind": "crop", "x": np.convolve(pad, k / k.sum(), mode="valid")}


def compose(frame, plan, k):
    import cv2

    h, w = frame.shape[:2]
    if plan["kind"] == "crop":
        cw = min(w, round(h * OUT_W / OUT_H))
        x = int(min(max(0, plan["x"][k] * w - cw / 2), w - cw))
        return cv2.resize(frame[:, x : x + cw], (OUT_W, OUT_H), interpolation=cv2.INTER_LINEAR)
    if plan["kind"] == "split":
        import numpy as np

        halves = []
        for fx, fy, fh in plan["faces"]:
            ch = int(min(h, max(0.45 * h, fh * h * 2.6)))
            cw = int(min(w, ch * OUT_W / (OUT_H / 2)))
            ch = int(cw * (OUT_H / 2) / OUT_W)
            x = int(min(max(0, fx * w - cw / 2), w - cw))
            y = int(min(max(0, fy * h - ch * 0.42), h - ch))
            halves.append(cv2.resize(frame[y : y + ch, x : x + cw], (OUT_W, OUT_H // 2), interpolation=cv2.INTER_LINEAR))
        return np.vstack(halves)
    # Whole frame over a blurred copy of itself.
    cw = min(w, round(h * OUT_W / OUT_H))
    x = (w - cw) // 2
    small = cv2.GaussianBlur(cv2.resize(frame[:, x : x + cw], (108, 192), interpolation=cv2.INTER_AREA), (0, 0), 6)
    canvas = cv2.resize(small, (OUT_W, OUT_H), interpolation=cv2.INTER_LINEAR) // 2
    fh = min(OUT_H, round(h * OUT_W / w))
    y = (OUT_H - fh) // 2
    canvas[y : y + fh] = cv2.resize(frame, (OUT_W, fh), interpolation=cv2.INTER_AREA)[:OUT_H]
    return canvas


# ----------------------------------------------------------------- captions


def stamp(t):
    c = max(0, round(t * 100))
    return f"{c // 360000}:{c // 6000 % 60:02}:{c // 100 % 60:02}.{c % 100:02}"


def clean(text):
    return re.sub(r"\s+", " ", re.sub(r"[{}\\]", "", text)).strip()


def make_ass(words, hook, seconds, stacked=()):
    """`stacked` lists the (start, end) times with two people, where captions sit between them."""
    head = f"""[Script Info]
ScriptType: v4.00+
PlayResX: {OUT_W}
PlayResY: {OUT_H}
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, OutlineColour, BackColour, Bold, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Words,Anton,96,&H00FFFFFF,&H00000000,&H80000000,0,1,8,3,2,80,80,520,1
Style: Hook,Anton,68,&H00141414,&H00FFFFFF,&H00FFFFFF,0,3,22,0,8,110,110,250,1

[Events]
Format: Layer, Start, End, Style, MarginV, Text
"""
    events = []
    if clean(hook):
        events.append(f"Dialogue: 1,{stamp(0)},{stamp(min(4, seconds))},Hook,0,{clean(hook)}")
    groups, now = [], []
    for w in words:
        if now and (len(now) >= 3 or w[1] - now[-1][2] > 0.6 or sum(len(x[0]) + 1 for x in now) + len(w[0]) > 18
                    or re.search(r"[.!?,…]$", now[-1][0])):
            groups.append(now)
            now = []
        now.append(w)
    if now:
        groups.append(now)
    for gi, group in enumerate(groups):
        limit = groups[gi + 1][0][1] if gi + 1 < len(groups) else seconds
        for i, word in enumerate(group):
            end = group[i + 1][1] if i + 1 < len(group) else min(limit, word[2] + 0.35)
            if end <= word[1]:
                continue
            text = " ".join(
                f"{{\\c&H4DE8FF&}}{clean(x[0]).upper()}{{\\c&HFFFFFF&}}" if j == i else clean(x[0]).upper()
                for j, x in enumerate(group)
            )
            margin = 905 if any(a <= word[1] < b for a, b in stacked) else 0
            events.append(f"Dialogue: 0,{stamp(word[1])},{stamp(end)},Words,{margin},{text}")
    return head + "\n".join(events) + "\n"


# ------------------------------------------------------------------- render


def render(spec_path):
    import cv2  # noqa: F401  (fail early if it is missing)

    with open(spec_path, encoding="utf-8") as f:
        spec = json.load(f)
    source, out = spec["source"], os.path.abspath(spec["out"])
    start, seconds = spec["start"], spec["end"] - spec["start"]
    src_w, src_h, _, has_audio = probe(source)
    h = min(src_h, 1080) if src_w >= src_h else min(src_h, 1920)
    h -= h % 2
    w = round(src_w * h / src_h / 2) * 2

    cuts, samples, total = analyse(source, start, seconds, src_w, src_h)
    if not total:
        raise RuntimeError("Part of the video could not be read.")
    say(progress=20)
    crop_frac = min(1, h * OUT_W / OUT_H / w)
    plans = []
    for n, first in enumerate(cuts):
        last = cuts[n + 1] if n + 1 < len(cuts) else total + FPS
        if src_w / src_h <= 0.6:  # already vertical
            import numpy as np

            plan = {"kind": "crop", "x": np.full(last - first, 0.5)}
        else:
            plan = plan_shot([s for s in samples if first <= s[0] < last], first, last, crop_frac)
        plans.append((first, last, plan))

    work = os.path.dirname(os.path.abspath(spec_path))
    shutil.copy(os.path.join(HERE, "Anton-Regular.ttf"), work)
    name = os.path.splitext(os.path.basename(spec_path))[0]
    words = [[t, round(s - start, 2), round(e - start, 2)] for t, s, e in spec["words"]]
    with open(os.path.join(work, f"{name}.ass"), "w", encoding="utf-8") as f:
        stacked = [(a / FPS, b / FPS) for a, b, p in plans if p["kind"] == "split"]
        f.write(make_ass(words, spec.get("hook", ""), seconds, stacked))

    # Relative names inside `work` avoid ffmpeg's awkward escaping of Windows paths.
    cmd = [ffmpeg(), "-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{OUT_W}x{OUT_H}", "-r", str(FPS), "-i", "-"]
    if has_audio:
        cmd += ["-ss", f"{start:.3f}", "-t", f"{seconds:.3f}", "-i", os.path.abspath(source), "-map", "0:v", "-map", "1:a:0",
                "-af", f"loudnorm=I=-14:TP=-1.5:LRA=11,afade=t=out:st={max(0, seconds - 0.15):.2f}:d=0.15",
                "-c:a", "aac", "-b:a", "160k", "-ar", "48000", "-ac", "2"]
    cmd += ["-vf", f"ass={name}.ass:fontsdir=.", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
            "-g", "60", "-movflags", "+faststart", "-shortest", "-f", "mp4", out + ".tmp"]
    enc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stderr=subprocess.PIPE, cwd=work)
    shot = 0
    try:
        for i, frame in enumerate(frames(source, start, seconds, w, h)):
            while shot + 1 < len(plans) and i >= plans[shot][1]:
                shot += 1
            first, last, plan = plans[shot]
            enc.stdin.write(compose(frame, plan, min(i, last - 1) - first).tobytes())
            if i % 60 == 0:
                say(progress=20 + round(79 * i / total))
        enc.stdin.close()
    except BrokenPipeError:
        pass
    error = enc.stderr.read().decode("utf-8", "replace")
    if enc.wait() != 0:
        raise RuntimeError(f"Making the clip failed. {error.strip()[-300:]}")
    os.replace(out + ".tmp", out)
    return {"layouts": [p["kind"] for _, _, p in plans], "seconds": round(seconds, 1)}


def main():
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8")
    command, *args = sys.argv[1:]
    try:
        if command == "check":
            import cv2  # noqa: F401
            import faster_whisper  # noqa: F401
            import yt_dlp  # noqa: F401

            result = {"ffmpeg": ffmpeg()}
        else:
            result = {"download": download, "transcribe": transcribe, "render": render}[command](*args)
        say(result=result)
    except Exception as err:  # the app shows this text to the person
        print(repr(err), file=sys.stderr)
        say(error=str(err) or type(err).__name__)
        sys.exit(1)


if __name__ == "__main__":
    main()

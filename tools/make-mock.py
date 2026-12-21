"""Builds fake .cbz volumes for testing the reader without Google Drive.

usage: python3 tools/make-mock.py   -> tools/mock-data/<folder>/<Vol. NN.cbz>
Volumes 1-4 are stored (no compression), 5-6 deflated, page 10 of each is a double-page spread.
Chapters are named like the real files: a folder per chapter ("Vol. 1 Ch. 2 - Title/..."). Vol 3
repeats the real Vol 82 mistake (skips a number, ends on the next volume's first), Vol 6 marks
chapters in file names ("c016"), Vol 7 doesn't mark them at all, and Vol 9 is a RAR5 archive
named .cbz (pages stored, with a quick-open list that leaves out the folder entries).
"""
import io, os, random, shutil, struct, zipfile, zlib
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.join(os.path.dirname(__file__), 'mock-data')
FOLDERS = {'Part 1 (Vol 1-4)': range(1, 5), 'Part 2 (Vol 5-6)': range(5, 7), 'Part 3 (Vol 7-)': range(7, 8)}
W, H, PAGES = 1100, 1600, 24


def font(size):
    for p in ['/System/Library/Fonts/Supplemental/Arial Bold.ttf', '/System/Library/Fonts/Helvetica.ttc']:
        if os.path.exists(p):
            return ImageFont.truetype(p, size)
    return ImageFont.load_default(size=size)


def page(vol, n, wide=False):
    w = W * 2 if wide else W
    im = Image.new('L', (w, H), 250)
    d = ImageDraw.Draw(im)
    rnd = random.Random(vol * 1000 + n)
    if n == 0:
        im = Image.new('RGB', (w, H), (30 + vol * 20, 60, 110))
        d = ImageDraw.Draw(im)
        d.ellipse((150, 300, 950, 1100), outline=(240, 220, 160), width=18)
        d.text((w / 2, 700), f'VOL {vol}', fill=(250, 240, 220), font=font(170), anchor='mm')
        d.text((w / 2, 1400), 'mock cover', fill=(250, 240, 220), font=font(60), anchor='mm')
    else:
        y = 60
        while y < H - 200:
            h = rnd.randint(280, 520)
            x = 60
            cols = rnd.choice([1, 2, 2, 3]) * (2 if wide else 1)
            cw = (w - 120 - (cols - 1) * 24) / cols
            for c in range(cols):
                x0 = 60 + c * (cw + 24)
                d.rectangle((x0, y, x0 + cw, min(y + h, H - 60)), outline=20, width=7)
                for _ in range(rnd.randint(3, 9)):
                    lx = x0 + rnd.uniform(20, cw - 20)
                    d.line((lx, y + 20, lx + rnd.uniform(-80, 80), min(y + h, H - 60) - 20), fill=rnd.randint(60, 180), width=3)
            y += h + 24
        label = f'{vol}-{n}' + (' spread' if wide else '')
        d.rounded_rectangle((w / 2 - 260, H / 2 - 110, w / 2 + 260, H / 2 + 110), 30, fill=255, outline=20, width=6)
        d.text((w / 2, H / 2), label, fill=10, font=font(120 if not wide else 110), anchor='mm')
    buf = io.BytesIO()
    im.convert('RGB').save(buf, 'JPEG', quality=80)
    return buf.getvalue()


TITLES = ['Romance Dawn', 'The Straw Hat', 'Enter Zoro', 'The Axe Hand', 'Pirate King', 'First Crew Mate',
          'Friends', 'Enter Nami', 'The Evil Woman', 'Incident at the Bar', 'Flee!', 'The Dog', 'Treasure',
          'Reckless!!', 'Gong', 'Versus!!', 'Difference in Skill', 'Devil Fruit', 'Pirate Crew', 'Captain',
          'Town', 'You Are Cats', 'Captain Usopp', 'The Lie']


def chapter_of(v, n):
    """(chapter number, title) for page n of volume v: 3 chapters of 8 pages each."""
    k = min(n // 8, 2)
    num = (v - 1) * 3 + k + 1
    if v == 3 and k >= 1:
        num += 1          # 7, 9, 10 -> tidied back to 7, 8, 9
    return num, TITLES[(num - 1) % len(TITLES)]


def page_name(v, n):
    num, title = chapter_of(v, n)
    if v == 6:
        return f'One Piece - c{num:03d} (v{v:02d}) - p{n:03d} [dig].jpg'
    if v == 7:
        return f'Vol {v:02d}/{v:02d}_{n:03d}.jpg'
    return f'Vol. {v} Ch. {num} - {title}/One Piece - Digital Colored Comics_{n % 8:02d}.jpg'


# --- a hand-built RAR5 archive (stored pages) ------------------------------------------------
def vint(x, width=0):
    out = bytearray()
    while True:
        b = x & 0x7f
        x >>= 7
        out.append(b | (0x80 if x or len(out) + 1 < width else 0))
        if not x and len(out) >= width:
            return bytes(out)


def block(body):
    data = vint(len(body)) + body
    return struct.pack('<I', zlib.crc32(data)) + data


def file_header(name, data=None):
    nb = name.encode()
    if data is None:  # folder
        spec = vint(0x01) + vint(0) + vint(0x10) + vint(0) + vint(0) + vint(len(nb)) + nb
        return block(vint(2) + vint(0) + spec)
    spec = vint(0x04) + vint(len(data)) + vint(0x20) + struct.pack('<I', zlib.crc32(data)) + vint(0) + vint(0) + vint(len(nb)) + nb
    return block(vint(2) + vint(0x02) + vint(len(data)) + spec)


def write_rar(path, v):
    sig = bytes([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01, 0x00])
    parts, cached, pos = [], [], 0
    seen_dirs = set()
    main_len = len(block(vint(1) + vint(0x01) + vint(7) + vint(0) + vint(6) + vint(1) + vint(1) + vint(0, 4)))
    pos = len(sig) + main_len
    for n in range(PAGES):
        name = page_name(v, n)
        d = name.rsplit('/', 1)[0]
        if d not in seen_dirs:
            seen_dirs.add(d)
            h = file_header(d)
            parts.append(h); pos += len(h)          # folders stay out of the quick-open list
        data = page(v, n, wide=(n == 10))
        h = file_header(name, data)
        cached.append((pos, h))
        parts.append(h + data); pos += len(h) + len(data)
    qo_pos = pos
    recs = b''
    for hp, h in cached:
        body = vint(0) + vint(qo_pos - hp) + vint(len(h)) + h
        rec = vint(len(body)) + body
        recs += struct.pack('<I', zlib.crc32(rec)) + rec
    qspec = vint(0) + vint(len(recs)) + vint(0) + vint(0) + vint(0) + vint(2) + b'QO'
    qo = block(vint(3) + vint(0x02) + vint(len(recs)) + qspec) + recs
    locator = vint(1) + vint(1) + vint(qo_pos - len(sig), 4)
    main = block(vint(1) + vint(0x01) + vint(len(vint(len(locator))) + len(locator)) + vint(0) + vint(len(locator)) + locator)
    assert len(main) == main_len, (len(main), main_len)
    end = block(vint(5) + vint(0) + vint(0))
    with open(path, 'wb') as f:
        f.write(sig + main + b''.join(parts) + qo + end)


shutil.rmtree(ROOT, ignore_errors=True)
for folder, vols in FOLDERS.items():
    os.makedirs(os.path.join(ROOT, folder), exist_ok=True)
    for v in vols:
        comp = zipfile.ZIP_STORED if v <= 4 else zipfile.ZIP_DEFLATED
        path = os.path.join(ROOT, folder, f'Vol. {v:02d}.cbz')
        with zipfile.ZipFile(path, 'w', comp) as z:
            z.writestr('ComicInfo.xml', f'<ComicInfo><Volume>{v}</Volume></ComicInfo>')
            for n in range(PAGES):
                z.writestr(page_name(v, n), page(v, n, wide=(n == 10)))
        print(path, os.path.getsize(path) // 1024, 'KB')
p3 = os.path.join(ROOT, 'Part 3 (Vol 7-)')
shutil.copy(os.path.join(p3, 'Vol. 07.cbz'), os.path.join(p3, 'Vol. 08 quota.cbz'))
write_rar(os.path.join(p3, 'Vol. 09.cbz'), 9)
print(os.path.join(p3, 'Vol. 09.cbz'), 'RAR5')

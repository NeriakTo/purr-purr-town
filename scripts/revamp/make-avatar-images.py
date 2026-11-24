"""新版網頁的頭像圖檔：從頭像原檔縮出網頁用的無失真 WebP，並寫一份清單。

執行方式（在倉庫根目錄手動執行；不在 npm 指令裡，也不進建置流程）：
    python3 -I scripts/revamp/make-avatar-images.py --source <原檔資料夾> [--out <輸出資料夾>]

需要：
- Python 3.10 以上，Pillow 12.2.0（要有 WebP 支援）。輸出和設計稿已核准的縮圖逐點相同，是在 Pillow 12.2.0 驗的；
  換別的版本重跑後，先把新圖和倉庫裡現有的圖逐點比對，有差異就不要換掉。
- 原檔資料夾裡放「<圖檔鍵>.png」，每張 1254 見方、RGB、沒有透明通道。原檔不進倉庫；本程式只讀，不改。

名單與尺寸表：
- 讀 src/revamp/avatar/avatar-catalog.json，網頁的頭像元件讀同一份。
- 每個尺寸各出 1 倍與 2 倍兩個檔：<圖檔鍵>-<尺寸>.webp、<圖檔鍵>-<尺寸×2>.webp。
- 加一個尺寸：在 avatar-catalog.json 的 sizes 加值，重跑本程式。

縮法：
- 在不透明的 RGB 原圖上用 Lanczos 一次縮到目標尺寸。不分段、不銳化、不調色、不裁切。
- 每個檔都從原檔各縮一次，不從別的縮圖再縮。

輸出：
- 預設寫到 src/revamp/avatar/images/。
- 另寫 manifest.json：每個檔的檔名、位元組數、SHA-256，以及原檔的 SHA-256 與 Pillow 版本。
- 清單不寫原檔的本機路徑。
"""
import argparse
import hashlib
import io
import json
import pathlib
import sys

from PIL import Image, features
import PIL

REPO = pathlib.Path(__file__).resolve().parents[2]
CATALOG = REPO / 'src' / 'revamp' / 'avatar' / 'avatar-catalog.json'
DEFAULT_OUT = REPO / 'src' / 'revamp' / 'avatar' / 'images'
MANIFEST = 'manifest.json'
SOURCE_SIZE = (1254, 1254)
SCALES = (1, 2)
# 無失真壓縮：像素和原本縮出來的一樣。quality 與 method 只影響壓縮力度與檔案大小，這裡用最大力度。
WEBP_OPTIONS = {'lossless': True, 'quality': 100, 'method': 6}


def fail(message):
    print(f'錯誤：{message}', file=sys.stderr)
    sys.exit(1)


def read_catalog():
    data = json.loads(CATALOG.read_text(encoding='utf-8'))
    keys = [entry['key'] for entry in data['avatars']]
    sizes = data['sizes']
    if len(set(keys)) != len(keys):
        fail('名單裡有重複的圖檔鍵')
    if not sizes or any(not isinstance(size, int) or size <= 0 for size in sizes) or len(set(sizes)) != len(sizes):
        fail(f'尺寸表要是不重複的正整數：{sizes}')
    return keys, sizes


def expected_files(keys, sizes):
    return [(key, size, scale, f'{key}-{size * scale}.webp') for key in keys for size in sizes for scale in SCALES]


def load_source(source_dir, key):
    path = source_dir / f'{key}.png'
    if not path.is_file():
        fail(f'原檔資料夾裡沒有 {key}.png')
    raw = path.read_bytes()
    image = Image.open(io.BytesIO(raw))
    image.load()
    if image.mode != 'RGB' or image.size != SOURCE_SIZE or 'transparency' in image.info:
        fail(f'{key}.png 要是 {SOURCE_SIZE[0]} 見方、RGB、沒有透明通道，收到 {image.mode} {image.size}')
    return image, hashlib.sha256(raw).hexdigest()


def encode(image, pixels):
    small = image.resize((pixels, pixels), Image.LANCZOS)
    buffer = io.BytesIO()
    small.save(buffer, 'WEBP', **WEBP_OPTIONS)
    return buffer.getvalue()


def main():
    parser = argparse.ArgumentParser(description='從頭像原檔縮出網頁用的無失真 WebP 與清單')
    parser.add_argument('--source', required=True, type=pathlib.Path, help='原檔資料夾（放 <圖檔鍵>.png）')
    parser.add_argument('--out', type=pathlib.Path, default=DEFAULT_OUT, help='輸出資料夾，預設 src/revamp/avatar/images/')
    args = parser.parse_args()

    if not features.check('webp'):
        fail('這份 Pillow 沒有 WebP 支援')
    if not args.source.is_dir():
        fail(f'找不到原檔資料夾：{args.source}')
    keys, sizes = read_catalog()
    files = expected_files(keys, sizes)

    args.out.mkdir(parents=True, exist_ok=True)
    wanted = {name for *_, name in files}
    extra = sorted(path.name for path in args.out.glob('*.webp') if path.name not in wanted)
    if extra:
        fail(f'輸出資料夾裡有名單以外的圖檔，先確認再刪：{", ".join(extra)}')

    # 先把原檔全部讀過、檢查過，再寫任何一個檔。
    sources = {key: load_source(args.source, key) for key in keys}

    avatars = []
    total = 0
    for key in keys:
        image, source_hash = sources[key]
        entry = {'key': key, 'source': {'file': f'{key}.png', 'sha256': source_hash}, 'files': []}
        for _, size, scale, name in (item for item in files if item[0] == key):
            content = encode(image, size * scale)
            (args.out / name).write_bytes(content)
            total += len(content)
            entry['files'].append({
                'size': size, 'scale': scale, 'pixels': size * scale, 'file': name,
                'bytes': len(content), 'sha256': hashlib.sha256(content).hexdigest(),
            })
        avatars.append(entry)
        print(key, ' '.join(f"{item['file']} {item['bytes']}" for item in entry['files']))

    manifest = {
        'generator': 'scripts/revamp/make-avatar-images.py',
        'pillow': PIL.__version__,
        'resample': 'Lanczos，一次縮到目標尺寸',
        'format': 'WebP 無失真',
        'sizes': sizes,
        'totalBytes': total,
        'avatars': avatars,
    }
    (args.out / MANIFEST).write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(f'{len(files)} 個檔，合計 {total} 位元組；Pillow {PIL.__version__}')


if __name__ == '__main__':
    main()

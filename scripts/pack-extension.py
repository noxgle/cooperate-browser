import argparse
import os
import zipfile

ap = argparse.ArgumentParser(description="Pack native/extension dir into an XPI (zip).")
ap.add_argument("--out", default="/tmp/ffmcp-native.zip")
ap.add_argument("--src", default="native/extension")
args = ap.parse_args()

if os.path.exists(args.out):
    os.remove(args.out)
with zipfile.ZipFile(args.out, "w", zipfile.ZIP_DEFLATED) as z:
    for root, _, files in os.walk(args.src):
        for f in files:
            full = os.path.join(root, f)
            z.write(full, os.path.relpath(full, args.src))
print("packed", args.out)

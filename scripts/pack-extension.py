import argparse
import os
import zipfile

ap = argparse.ArgumentParser(description="Pack native/extension dir into an XPI (zip).")
ap.add_argument("--out", default="/tmp/ffmcp-native.zip")
ap.add_argument("--src", default="native/extension")
args = ap.parse_args()

# The source keeps __WS_PORT__ so parallel stacks can bake their own port
# at image build time. Local packs must bake it too, otherwise the extension
# dials a URL with a non-numeric port and never connects to the host.
ws_port = os.environ.get("FF_NATIVE_WS_PORT", "8765")

if os.path.exists(args.out):
    os.remove(args.out)
with zipfile.ZipFile(args.out, "w", zipfile.ZIP_DEFLATED) as z:
    for root, _, files in os.walk(args.src):
        for f in files:
            full = os.path.join(root, f)
            rel = os.path.relpath(full, args.src)
            if f == "background.js":
                with open(full, "rb") as src:
                    z.writestr(rel, src.read().replace(b"__WS_PORT__", ws_port.encode()))
            else:
                z.write(full, rel)
print("packed", args.out, "ws port", ws_port)

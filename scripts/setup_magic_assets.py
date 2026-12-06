"""Install the pinned browser distributions used by /magic without a bundler."""

from hashlib import sha256
from http.client import IncompleteRead
from io import BytesIO
from pathlib import Path
from tarfile import open as open_tar
from tempfile import NamedTemporaryFile
from urllib.request import Request, urlopen


VENDOR = Path(__file__).resolve().parents[1] / "js" / "magic" / "vendor"
NPM = "https://registry.npmjs.org/"
GOOGLE = "https://storage.googleapis.com/mediapipe-models/"


def download(url, checksum):
    for attempt in range(3):
        try:
            request = Request(url, headers={"Connection": "close"})
            with urlopen(request, timeout=18) as response:
                payload = response.read()
        except (OSError, IncompleteRead):
            if attempt == 2:
                raise
            continue
        if sha256(payload).hexdigest() != checksum:
            raise ValueError(f"Unexpected checksum for {url}")
        return payload


def save(name, data):
    path = VENDOR / name
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=path.parent, delete=False) as file:
        temporary = Path(file.name)
        try:
            file.write(data)
            file.close()
            temporary.chmod(0o644)
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)


def unpack(name, url, checksum, files):
    with open_tar(fileobj=BytesIO(download(url, checksum)), mode="r:gz") as archive:
        for filename in files:
            with archive.extractfile(f"package/{filename}") as source:
                save(f"{name}/{filename}", source.read())


def main():
    unpack("three", NPM + "three/-/three-0.179.1.tgz",
           "8384b0c13ced6dd3f9f0f3beba730f94c8c6a4774e04185e08076407c490a3d9",
           ["build/three.module.min.js", "build/three.core.min.js", "LICENSE"])
    unpack("rapier", NPM + "@dimforge/rapier3d-compat/-/rapier3d-compat-0.19.3.tgz",
           "09c411bc02d85a2bcf9b2cb01b55fca2edcb6fad52e1e093ddafd25d66db087c",
           ["rapier.mjs"])
    unpack("mediapipe", NPM + "@mediapipe/tasks-vision/-/tasks-vision-0.10.21.tgz",
           "343736570f433c0100ffc360dbe70f09cc502a5fc573f5cd95954692edc9cfde",
           ["vision_bundle.mjs", "wasm/vision_wasm_internal.js", "wasm/vision_wasm_internal.wasm",
            "wasm/vision_wasm_nosimd_internal.js", "wasm/vision_wasm_nosimd_internal.wasm"])
    save("mediapipe/hand_landmarker.task", download(
        GOOGLE + "hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
        "fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1",
    ))
    save("mediapipe/LICENSE", download(
        "https://raw.githubusercontent.com/google-ai-edge/mediapipe/v0.10.21/LICENSE",
        "8707eef0533987efc5b155d64761eeb6e20793f50b9bd1a68dad1cf4719d0ed8",
    ))
    save("rapier/LICENSE", download(
        "https://raw.githubusercontent.com/dimforge/rapier.js/v0.19.3/LICENSE",
        "4c05555705e3efde601fb1252ae48f1d63992af8a8fb8947745b7fa834e8f519",
    ))


if __name__ == "__main__":
    main()

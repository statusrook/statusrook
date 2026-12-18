"""CVE-2026-124747: reject an oversized FTP resume offset before RETR/data."""
import socket
import subprocess
import tempfile
import threading
from pathlib import Path


def main(binary="/bin/busybox", expect_vulnerable=False):
    commands, failures = [], []
    offset = (1 << 31) + 65536
    with socket.socket() as control, socket.socket() as data:
        control.bind(("127.0.0.1", 0))
        control.listen()
        control.settimeout(10)
        data.bind(("127.0.0.1", 0))
        data.listen()
        port = data.getsockname()[1]

        def serve():
            try:
                with control.accept()[0] as connection:
                    connection.settimeout(10)
                    with connection.makefile("rwb", buffering=0) as stream:
                        stream.write(b"220 isolated regression fixture\r\n")
                        while line := stream.readline():
                            command = line.decode("ascii").strip().split(" ", 1)[0]
                            commands.append(command)
                            replies = {"USER": "331 password", "PASS": "230 logged in", "TYPE": "200 binary",
                                       "SIZE": "213 1", "EPSV": f"229 Entering Extended Passive Mode (|||{port}|)",
                                       "PASV": f"227 Entering Passive Mode (127,0,0,1,{port//256},{port%256})",
                                       "REST": "350 resume accepted", "RETR": "550 no data sent", "QUIT": "221 goodbye"}
                            stream.write((replies.get(command, "500 unsupported") + "\r\n").encode())
                            if command in ("RETR", "QUIT"):
                                break
            except Exception as error:
                failures.append(error)

        thread = threading.Thread(target=serve, daemon=True)
        thread.start()
        with tempfile.TemporaryDirectory(prefix="statusrook-ftp-") as directory:
            file = Path(directory) / "partial"
            with file.open("wb") as partial:
                partial.truncate(offset)  # sparse file; no multi-gigabyte allocation
            result = subprocess.run([binary, "wget", "-c", "-O", str(file),
                                     f"ftp://127.0.0.1:{control.getsockname()[1]}/fixture"],
                                    env={"PATH": "/usr/bin:/bin", "LC_ALL": "C"},
                                    capture_output=True, text=True, timeout=10)
            thread.join(timeout=10)
            assert not thread.is_alive() and not failures, failures
            assert result.returncode != 0, "Invalid resume succeeded"
            if expect_vulnerable:
                assert "REST" in commands and "RETR" in commands, commands
            else:
                assert f"REST offset {offset} exceeds file size 1" in result.stderr, result.stderr
                assert "REST" in commands and "RETR" not in commands, commands
            assert file.stat().st_size == offset
        print("Original binary reached RETR (negative control; no data sent)" if expect_vulnerable else
              "BusyBox FTP resume rejected before RETR/data; sparse partial file unchanged")


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", default="/bin/busybox")
    parser.add_argument("--expect-vulnerable", action="store_true")
    args = parser.parse_args()
    main(args.binary, args.expect_vulnerable)

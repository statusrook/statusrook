"""Relay integration output without printing synthetic secret markers."""
import sys


def scan(lines, output):
    clean = True
    for line in lines:
        if b"STATUSROOK_CANARY_" in line:
            clean = False
            continue
        if clean:
            output.write(line)
    return clean


if __name__ == "__main__":
    if not scan(sys.stdin.buffer, sys.stdout.buffer):
        sys.exit("Synthetic secret appeared in integration logs, remaining output suppressed")
    print("Synthetic secret log check passed")

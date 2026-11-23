#!/bin/sh
# Synthesizes the voice fixtures with macOS `say` (this Mac has no microphone).
# Format = what the G2 delivers: 16 kHz, signed 16-bit little-endian, mono.
set -eu
cd "$(dirname "$0")/../fixtures/voice"
say -v Samantha -o batch_shipped.wav --data-format=LEI16@16000 "Batch shipped."
say -v Daniel -o batch_shipped_daniel.wav --data-format=LEI16@16000 "Batch shipped."
say -v Samantha -o ship_monday.wav --data-format=LEI16@16000 "The kiln broke, orders ship Monday."
say -v Samantha -o sold_out.wav --data-format=LEI16@16000 "Blue mugs sold out."
say -v Samantha -o shipped_except_lena.wav --data-format=LEI16@16000 "Everything shipped except Lena."
ls -l

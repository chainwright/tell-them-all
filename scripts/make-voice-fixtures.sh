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
# Day 4: the seller answers questions that are not in her list (sim-day).
say -v Samantha -o answer_norway.wav --data-format=LEI16@16000 "Yes, we ship to Norway. It's eighteen euros and takes about a week."
say -v Samantha -o answer_custom_mug.wav --data-format=LEI16@16000 "Yes, I can make one. Custom mugs take two weeks."
say -v Samantha -o answer_espresso_price.wav --data-format=LEI16@16000 "The espresso cup is fifteen euros."
ls -l

# Workspace save benchmark

## Pilot decision

The pilot is a local workspace with about 1 MiB of unrelated history, two editing devices, three open agent turns waiting for a provider, a reader and a terminal. Provisional budgets are 100 ms p95 for a document edit, 50 ms p95 for an unrelated state read and terminal echo, 250 ms worst interaction, 256 MiB server peak memory and 2 s for orderly shutdown.

If the candidate exceeds any budget in at least two of three pilot runs on either host, prototype transactional storage. Otherwise retain snapshots for the pilot and repeat before growing it. These are planning targets for this workload. CI checks the experiment and recovery assertions only. No timing threshold controls publication.

## Observations

**Retain snapshots for the pilot.** Every candidate run with two editors and three open turns met the budgets on both hosts. The [Mac measurements](storage-benchmark-mac.md) used runtime commit `776f490be5b6`. The [Linux measurements](storage-benchmark-linux.md) used the synthetic pull request merge `a5ef77ba7674` in [workflow run 52631587260](https://github.com/matt-riley/bloodwaffle/actions/runs/52631587260). Both used the same v0.1.6 baseline and seed.

| Pilot measurement | Mac v0.1.6 | Mac candidate | Linux v0.1.6 | Linux candidate |
| --- | ---: | ---: | ---: | ---: |
| Edit p95 (ms) | 9.58 | 8.25 | 3.81 | 3.71 |
| State read p95 (ms) | 9.84 | 8.46 | 3.88 | 3.79 |
| Terminal echo p95 (ms) | 13.65 | 12.14 | 5.33 | 6.52 |
| Median shutdown (ms) | 27.86 | 26.43 | 14.07 | 15.24 |
| Peak memory (MiB) | 10.2 | 10.5 | 18.8 | 18.9 |

Overlapping per-run ranges and varying system load limit conclusions about small timing changes. On the candidate, median ordered commit took 5.47 ms on Mac and 1.37 ms on Linux. Encoding the full site took 0.21 ms and 0.32 ms respectively. Saving 25 changes wrote about 24.52 MiB at pilot size and 101.20 MiB in the stress case. Keep monitoring disk latency and total bytes as history grows.

## Repeat the experiment

Use a full Git checkout with the repository’s pinned Blood toolchain, Node, npm and the usual build dependencies on macOS or Linux.

```sh
node --test tests/storage-bench.test.mjs
sh tests/storage-bench.sh
```

The script builds v0.1.6 (`5d204d73e001`) and the checked-out commit in a private temporary directory. It uses the public API to populate each disposable workspace, a loopback provider, a real PTY and the server’s normal ordered snapshot writes. It never accepts a path to an existing workspace. The Linux benchmark workflow runs on pull requests changing the experiment, publishes a job summary and uploads only the two reports. Local reports are `build/storage-bench.md` and `build/storage-bench.json`.

| Profile | Edits to the unrelated document | Text attachments in a completed turn |
| --- | ---: | ---: |
| Small | 0 | 1 × 1 KiB |
| Pilot | 4 × 240 KiB | 2 × 16 KiB |
| Stress | 16 × 256 KiB | 6 × 6 KiB |

Each profile runs with one editor and zero or one open turn, then two editors and three open turns. Open turns wait on a local provider that sends an initial chunk and holds the stream. Model setup and the attachment turn finish before sampling. The editors alternate between two authenticated devices and separate documents. Every edit races an unrelated project state read and a shell command. Terminal times include input, polling at 1 ms intervals and reception of a marker produced by `printf`.

After one warm-up, each run measures 20 edit/read/echo rounds followed by five separate team messages. Idle edits can reuse the content cache. A team message takes the full transaction path. Bytes written count the visible lengths of those 25 complete JSON replacements, excluding filesystem metadata, setup and shutdown. Memory is the process high-water mark through the last save. Compare memory within the same operating system. Shutdown measures SIGTERM to clean process exit with the terminal open. The fixture checks final document contents, history, attachment bodies, messages, one stop per active turn after restart and no additional provider calls.

The standalone phase probe uses the same revision and saved workspace after shutdown. It copies and encodes the whole site and one edited item, then writes encoded bytes to its own scratch file. It measures the staged write and ordered commit separately. These independent medians explain cost without assuming the server makes every copy on every request. Phase times should not be added to estimate request latency.

The script alternates build order, uses seed `66090` and repeats every combination three times. It reports nearest-rank percentiles and the maximum. Temporary project paths, timings and generated credentials differ between trials. No production data is used. Machine load, storage and filesystem caching can change the results. Re-run the experiment on deployment hardware before increasing the pilot size.

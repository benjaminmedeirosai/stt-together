# Together

Together streams live audio from approved browsers to a Mac for Apple Speech transcription. The [web client](https://benjaminmedeirosai.github.io/stt-together/) joins a room hosted by the Mac companion.

## Project layout

| Directory | Contents |
| --- | --- |
| `docs/` | Static browser client published by GitHub Pages |
| `companion/` | SwiftUI host, WebRTC room manager, app icon and build script |
| `backend/` | Python loopback server, streaming sessions and Swift speech helper |
| `tests/` | Node tests and an optional macOS integration harness |
| `scripts/` | Browser asset versioning |

## Run Together

1. Build with `sh companion/build.sh` and double-click **Together.app** in this folder. The companion starts its own services, checks English (US) Apple Speech and restores its last room. Leave the Mac awake and online.
2. Choose **GitHub Pages → Open Room** to invite other devices, or **Local preview → Open Room** for development. The preview is served on this Mac at port 8082 or a free fallback port. No separate Terminal command is required.
3. Enter your name in the browser. Compare the six digits in the browser popup and the Mac approval sheet before approving. If you choose **Later**, select **Review** under Join requests. The browser starts muted.
4. Turn on the microphone when everyone nearby knows they will be recorded. **Recording History** and **Show Files** are available in the Mac app. The Mac hosts without an open browser tab.
5. Close the management window to continue hosting from the menu bar. **Stop Hosting** or **Quit Together** ends the session. Launch at login is opt-in.

**New Conversation** starts fresh captions in the current room. **New Room** disconnects clients, rotates the invitation and preserves device approvals. **Disconnect** ends an active connection. **Revoke** also removes the browser's approval. **Reject** blocks the browser key across rooms. Expand a rejected browser to review its details. **Undo rejection** lets it ask again after reloading. A new profile or cleared site storage creates a different identity. Display names are editable. Match the code with the person you intend to admit.

## Browser access

The local preview is for this Mac only. Select **GitHub Pages** in the companion and use **Open Room → Room & invite** for the QR code. The published origin needs its own approval. Use the eight-character code shown on the Mac, for example `#6919963c`. Previous links containing a five-character code or a full public key must be replaced.

The room code only locates a host through PeerJS. The first connection relies on comparing the codes with the Mac owner. The browser remembers the host public key for that room after approval and stops if it changes. The Mac issues a random approval ID to the browser. Each return requires that ID plus a fresh signature from the browser key stored in IndexedDB. Existing approvals from the previous version receive an ID on their first signed reconnect. Clearing site data, changing browser profiles or switching origins requires a new approval. If the key cannot be saved, the browser can join for that visit only. The Mac discards audio from pending clients and sends them no roster or captions.

Click the browser status or **Connection diagnostics** inside the approval popup to inspect the current stage. The Mac status opens a summary of handshakes, approvals and the last event. Browser type, platform, language, user agent, address and connection type are visible to the host and saved with approved or rejected keys. Client-reported information can be spoofed. WebRTC may hide an address or report a relay.

A WebRTC warning means a data channel could not open. Try another network and check VPN or browser restrictions. A host or signaling outage gets a separate message. No microphone permission is needed for the preflight.

## Mac implementation

The SwiftUI app owns a WebKit instance with inactive scheduling disabled, the bundled Python service and Apple Speech helper. Browser clients send PCM over PeerJS data channels. The Mac gates and transcribes audio and sends shared captions back over those channels. Its private loopback service uses a random port and path. The preview origin serves static client files only.

The host key, room code, approved and rejected device records are stored in `~/Library/Application Support/Together/host.json` with owner-only permissions. Keep this file private. Audio and history live under `~/Library/Application Support/Together/Recordings/`. The older project assets directory is left untouched.

## Build and test

Run `sh companion/build.sh` from this folder with the existing Xcode toolchain on macOS 26. The local build uses the existing Python at `/opt/homebrew/bin/python3` and English (US) SpeechTranscriber assets. It is ad hoc signed for local use. Rebuild after changing the host or web assets.

GitHub Pages publishes the `/docs` folder on `main`. Run `python3 scripts/version_assets.py` before committing web changes. The app build also runs this step. Keep recordings, host settings and build artifacts out of Git.

## Captions and history

**Background chat** next to A− and A+ displays extra words from your own microphone in gray inside your Live captions. The viewer aligns matching words and uses timestamps to place quiet phrases. Before your first gated caption, quiet speech appears on its own. Tap a gray word to inspect the gate or apply a suggested threshold. Wording differences and timing can cause temporary mismatches. Compatible Apple Speech providers run the ungated pass while the mic is on, even when the display is hidden. Only the sender receives this comparison over the room connection. The provider saves the ungated audio and transcripts in 20-second clips, adding about 115 MB per unmuted speaker-hour.

Every conversation shows a short ID because numbering starts over in a new room. Use Rename in History to give a conversation a private label in this browser. Select a speaker for a continuous player, waveform and clickable transcript. Green bands identify gate-selected clips, including ones without recognized words. Use + and − to zoom, the arrows or slider to pan, and Fit to return to the full recording. Select a clip to seek to its start. Revision ranges play in the same speaker player. Older sessions play saved clips back to back because audio between them was never saved. The question marks explain timing and other terms.

With updated clients and provider, the sender transmits every unmuted 20 ms frame with its threshold. The provider saves full audio in ten-second WAV parts and also stores individual gate-selected clips. The player joins parts in capture order, omitting muted time. Full audio alone uses about 115 MB per speaker per unmuted hour. Mute before closing the tab to finish saving.

The waveform shows 20 ms RMS levels. Hover to read the time, RMS and gate at the pointer. Move away to follow playback. Pinch over the waveform to zoom around the pointer and scroll sideways to pan. Change the dBFS range to zoom vertically. The dotted orange line follows the recorded gate. **Clips** shows gated turns. **Background** shows ungated passes, including speech also captured by the gate. Earlier recordings may lack these passes.

**Words** toggles a single scrolling row. Thin lines connect labels to audio starts. Select a word to seek. ≈ indicates estimated timing. Drag over the waveform on the Mac and choose **Gate off** or a threshold before **Transcribe selection**. The selection runs through a fresh live gate with no context outside its boundaries. Clear the selection to transcribe the entire track ungated. Results are temporary and leave saved clips unchanged.

Expand a clip for its reference and transcript revisions. Each revision’s RMS column measures the recorded samples in its Audio range. Timing data remains in the recording metadata. The timestamp is when the provider received the start of the turn. First text and start-to-final measure elapsed browser time, including audio capture. Finish wait covers flushing and exiting the helper. Result times are measured on the Mac from the start of the streaming session. Partials may be revised and a final may commit only one part of an utterance.

The saved trace retains audio chunk and request timing for later analysis.

Run `node --test tests/*.test.mjs` to check the gate and peak history. Audio uses 20 ms mono frames at 16 kHz PCM16. The live gate opens after 60 ms above threshold, includes up to 500 ms of pre-roll, and closes after 2 seconds more than 5 dB below threshold or about 55 seconds of audio.

The volume display covers three seconds with 75 bars. Each represents the maximum absolute sample before downsampling over 40 ms. The number is the highest peak in the rightmost second. Live starts at −60 to −20 dBFS. Use − or + beside Peak to widen or narrow the view without changing the gate. The widest range is −70 to 0 dBFS. Yellow starts at −12 dBFS, red at −3 dBFS. The separate noise gate uses frame RMS.

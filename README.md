# Emberline

Your personal AI video editor. It runs on your PC, and everything except Claude and Higgsfield is free.

## Open it
- Double-click **Emberline** on your desktop (it is in the Start menu too), or
- double-click `Emberline.bat` in this folder.

## One-time setup (only you can do these)
1. **Claude key**: click the gear (top right), find **AI assistant — Claude**, paste your key from console.anthropic.com, and click **Save**.
2. **Higgsfield**: click **Connect Higgsfield** (top right) and sign in in the browser window that opens. Generations then use your plan's credits.
3. **Auto-captions** (optional, free): **Text** panel, then **Set up auto-captions**. It downloads a speech-recognition model (about 160 MB) once.

## Slow motion, sound and music
- **Slow motion** is smoothed automatically with motion blur. For the smoothest result, select the clip and pick **Optical flow** under **Slow motion** in Properties (the export takes longer).
- **Sound in slow motion** plays at normal speed by default. You can switch it to **Muted** or **Slowed** in the same place.
- **Separate audio from video**: right-click a clip, or use the button under **Sound** in Properties. The sound moves to its own track, and speed changes no longer affect it.
- **Music**: the **Music** panel searches about 1,400 tracks from Kevin MacLeod (Incompetech) plus hundreds of thousands of Creative Commons tracks (Jamendo and others, through Openverse). It's free, with no sign-up. Click ▶ to listen and **+** to add a track. The assistant picks from the same library and avoids songs you've already used.
- **Credits**: these licenses ask you to credit the artist. Each export saves a `… - music credits.txt` file next to the video, ready to paste into your video description. Tracks marked **Non-commercial** are fine for personal videos, but not for monetized ones. Turn on **Only music OK for monetized videos** to hide them.

## Exporting
- Exports run in the background at low priority, so you can keep using your PC while one renders.
- If your PC gets low on memory during an export, Emberline stops the export and tells you, instead of letting the PC freeze. Exporting at 1080p takes far less memory and time than 4K.

## iPhone and iPad
Emberline also runs on your iPhone and iPad, installed through TestFlight. Everything stays in step with the PC through iCloud Drive: projects, clips, music, AI generations, exports and your keys.
- **Linking a device (once)**: open Emberline on the iPhone or iPad and follow the three welcome steps:
  1. Choose **iCloud Drive › Emberline**.
  2. Scan the pairing code from the PC (**Settings → iPhone & iPad → Show pairing code**).
  3. Import a video.
- **Keys**: change your Claude key or Higgsfield sign-in on any device, and the others pick it up within a minute. In iCloud the keys are locked with your pairing code. On the PC they're protected by Windows; on the phone and iPad they're kept in the Keychain.
- **Higgsfield**: sign in on the PC. The sign-in comes over to the phone and iPad by themselves.
- **Auto-captions** are made on the PC for now. They appear on the other devices automatically.
- **Exports on the phone** use Apple's video encoder. Tap **Export**, then the share button, to save the video to Photos or AirDrop it.
- **New versions**: the app is built in the cloud from this folder's GitHub repository, so every update reaches TestFlight on its own. TestFlight builds last 90 days, and each new build resets that.

## Where things go
- Projects, clips you import, exports, AI generations and downloaded music: `iCloud Drive\Emberline\` (or `Documents\Emberline\` if iCloud for Windows isn't installed). Imported clips are copied in, so your other devices can open them.
- Settings and your keys (encrypted with Windows' own protection): the `data` folder here. Never share `data\secrets.bin`.

## Handy keys
Space play/pause · S split · Delete remove · Ctrl+Z / Ctrl+Shift+Z undo/redo · Ctrl+S save · Ctrl+E export

## For later
- Shortcuts missing? Run `powershell -ExecutionPolicy Bypass -File tools\make-shortcut.ps1`
- Tests: `npm run test:all` (none of them spend money: the AI and music tests use fake local stand-ins)

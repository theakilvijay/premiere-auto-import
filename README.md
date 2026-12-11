# Auto Import for Premiere Pro

One-click import of a folder's media into the selected bin. Needs Premiere Pro 25.6 or later.

Free to use. Tested only on Premiere Pro 2027 on a Mac; Windows and older versions are untested.

## Install

1. Download [`AutoImport.ccx`](https://github.com/theakilvijay/premiere-auto-import/releases/latest/download/AutoImport.ccx).
2. Double-click it and approve it in Creative Cloud.
3. Restart Premiere if the panel is missing.

Open it from the UXP Plugins menu (under Window in some versions).

## Use

1. Choose the bin in the panel's **Bin** list. The list also follows you: selecting a bin, or a
   clip inside one (bin tabs included), switches to that bin.
2. Click **Import**. The first time, pick the folder for that bin.
3. After that, each click on **Import** brings in only media that is not in the project yet.

Each bin remembers its own folder. Renaming or moving a bin, or saving the project under a
new name or location, means choosing the folder again.

## Behaviour

- Subfolders become sub-bins. Empty folders, hidden files and Premiere preview folders are skipped.
- Files still being copied are held back and listed; click Import again once they finish.
- Formats are listed in `plugin/src/formats.js`. Premiere has no API for this, so edit as needed.
- Not handled specially: clips a camera splits across several files, and numbered image
  sequences (each still is imported separately).

## Develop

- Test the import logic: `node --test test/`
- Rebuild the installable file: `./package.sh`

## License

[MIT](LICENSE)

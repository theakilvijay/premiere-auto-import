// File extensions the plugin imports. Premiere offers no API to list what it
// supports, so this list is maintained by hand: add or remove entries freely.
// Some formats (e.g. braw) also need the maker's own Premiere importer.
const EXTENSIONS = new Set([
  // Video
  "mp4", "m4v", "mov", "mxf", "avi", "mpg", "mpeg", "m2v", "m2t", "m2ts", "mts",
  "ts", "3gp", "wmv", "webm", "dv", "vob", "insv",
  // Camera raw
  "r3d", "braw", "ari", "arx", "crm", "dng", "nev",
  // Audio
  "wav", "mp3", "aac", "m4a", "aif", "aiff", "bwf", "wma",
  // Stills and graphics
  "jpg", "jpeg", "png", "tif", "tiff", "psd", "ai", "eps", "bmp", "gif",
  "heic", "heif", "tga", "dpx", "exr", "webp",
]);

// Files Premiere and cameras write beside media; not worth reporting as skipped.
const isSidecar = (name) => /\.(pek|cfa|ims|mpgindex|xmp|thm)$/i.test(name);

function isSupported(name) {
  const dot = name.lastIndexOf(".");
  return dot > 0 && EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

module.exports = { EXTENSIONS, isSupported, isSidecar };

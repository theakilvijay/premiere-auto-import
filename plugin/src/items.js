/** Helpers for telling Premiere's project items apart. */
function createItems(ppro) {
  const { TYPE_BIN, TYPE_ROOT } = ppro.ProjectItem;
  const tryCast = (type, item) => {
    try {
      return type.cast(item) || null;
    } catch (error) {
      return null;
    }
  };
  const asClip = (item) => tryCast(ppro.ClipProjectItem, item);
  const asFolder = (item) => {
    // Reading the type is several times cheaper than casting every item.
    if (typeof item.type === "number" && TYPE_BIN !== undefined) {
      const isFolder = item.type === TYPE_BIN || item.type === TYPE_ROOT;
      return isFolder ? tryCast(ppro.FolderItem, item) : null;
    }
    return asClip(item) ? null : tryCast(ppro.FolderItem, item);
  };
  return { asClip, asFolder };
}

module.exports = { createItems };

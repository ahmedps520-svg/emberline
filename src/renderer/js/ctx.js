// Shared handles between editor modules (filled in by app.js at startup).
export const ctx = {
  player: null,
  seek: () => {},
  edit: () => {},
  importFiles: async () => [],
  openPanel: () => {},
  showProps: () => {},
  showAssistant: () => {},
  openVfx: () => {},
  appInfo: {},
};

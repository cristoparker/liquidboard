/* electron-builder config (was the "build" block in package.json).
   The auto-update feed URL comes from app.config.json so there is one place to change the domain. */
const cfg = require('./app.config.json');

module.exports = {
  appId: 'app.liquidboard.desktop',
  productName: 'Liquid Board',
  directories: { output: 'dist', buildResources: 'build' },
  files: ['index.html', 'cloud.js', 'cloud-ui.js', 'live.js', 'fonts/**', 'backgrounds/**', 'electron/**', 'build/icon.png', 'app.config.json', 'package.json'],
  // electron-updater "generic" provider: latest.yml / latest-mac.yml + installers served by the Worker from R2
  publish: [{ provider: 'generic', url: cfg.updatesUrl }],
  mac: {
    category: 'public.app-category.productivity',
    icon: 'build/icon.png',
    // macOS only applies auto-updates to code-signed apps; unsigned builds fall back to "Download" in the update window
    target: [{ target: 'dmg', arch: ['arm64', 'x64'] }, { target: 'zip', arch: ['arm64', 'x64'] }]
  },
  win: {
    icon: 'build/icon.png',
    signAndEditExecutable: false,
    target: [{ target: 'nsis', arch: ['x64'] }]
  },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    artifactName: 'Liquid-Board-Setup-${version}.${ext}'
  },
  dmg: { artifactName: 'Liquid-Board-${version}-${arch}.${ext}' }
};

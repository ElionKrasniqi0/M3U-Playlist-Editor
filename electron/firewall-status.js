'use strict';

const { execFile } = require('child_process');

function readFirewallProfiles() {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      resolve({
        available: false,
        enabled: false,
        profiles: [],
        notice: 'Firewall status is reported on Windows only. The playlist server does not change firewall settings.',
      });
      return;
    }

    execFile(
      'netsh',
      ['advfirewall', 'show', 'allprofiles', 'state'],
      { windowsHide: true, timeout: 4000 },
      (error, stdout) => {
        if (error) {
          resolve({
            available: false,
            enabled: true,
            profiles: [],
            notice: 'Windows Firewall status could not be read. If the TV cannot connect, allow M3U Studio inbound on Private networks. The app will not change the firewall.',
          });
          return;
        }

        const text = String(stdout || '');
        const profiles = [];
        const blocks = text.split(/Profile Settings:/i).slice(1);
        blocks.forEach((block) => {
          const lines = block.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
          const name = (lines[0] || 'Profile').replace(/:$/, '');
          const stateLine = lines.find((line) => /^State\s+/i.test(line)) || '';
          const enabled = /ON/i.test(stateLine);
          profiles.push({ name, enabled });
        });

        const enabled = profiles.some((profile) => profile.enabled);
        resolve({
          available: true,
          enabled,
          profiles,
          notice: enabled
            ? 'Windows Firewall is on. Allow M3U Studio inbound access on Private networks for the playlist port. M3U Studio does not disable or weaken the firewall.'
            : 'Windows Firewall reports that profiles are off. M3U Studio still does not change firewall settings.',
        });
      }
    );
  });
}

module.exports = {
  readFirewallProfiles,
};

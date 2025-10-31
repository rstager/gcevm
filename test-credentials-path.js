// Quick test to verify credentials path detection
const path = require('path');
const fs = require('fs');

console.log('Testing credentials path detection...\n');

// Check environment variable
console.log('GOOGLE_APPLICATION_CREDENTIALS env var:', process.env.GOOGLE_APPLICATION_CREDENTIALS || 'NOT SET');
console.log('APPDATA env var:', process.env.APPDATA || 'NOT SET');
console.log('\n');

// Windows path
const windowsCredPath = path.join(
    process.env.APPDATA || '',
    'gcloud', 'application_default_credentials.json'
);

console.log('Checking Windows path:', windowsCredPath);
console.log('File exists:', fs.existsSync(windowsCredPath));

if (fs.existsSync(windowsCredPath)) {
    const stats = fs.statSync(windowsCredPath);
    console.log('File size:', stats.size, 'bytes');
    console.log('Last modified:', stats.mtime);
}

console.log('\n');

// Unix path (for completeness)
const os = require('os');
const unixCredPath = path.join(
    os.homedir(),
    '.config', 'gcloud', 'application_default_credentials.json'
);

console.log('Checking Unix path:', unixCredPath);
console.log('File exists:', fs.existsSync(unixCredPath));

'use strict';

const util = require('util');

// LOG_MODE: 'normal' | 'debug'
// Backwards-compatible: if DEBUG env var is 'true' then enable debug mode.
const LOG_MODE = (process.env.LOG_MODE && process.env.LOG_MODE.toLowerCase() === 'debug') || process.env.DEBUG === 'true' ? 'debug' : 'normal';

function timestamp() {
  return new Date().toLocaleTimeString('vi-VN');
}

function format(...args) {
  return util.format.apply(null, args);
}

function writeOut(level, colorFn, icon, args) {
  const msg = format.apply(null, args);
  const out = `[${timestamp()}] [${level}] ${msg}`;
  if (colorFn) {
    console.log(colorFn(out));
  } else {
    console.log(out);
  }
}

function colorize(color, str) {
  const colors = {
    red: '\x1b[31m',
    green: '\x1b[32m',
    yellow: '\x1b[33m',
    reset: '\x1b[0m'
  };
  return `${colors[color] || ''}${str}${colors.reset}`;
}

module.exports = {
  // User-facing info messages (kept in both modes)
  info: function() {
    writeOut('INFO', null, null, arguments);
  },

  // Debug messages (only printed when LOG_MODE === 'debug')
  debug: function() {
    if (LOG_MODE !== 'debug') return;
    writeOut('DEBUG', null, null, arguments);
  },

  success: function() {
    // success messages are user-facing; keep visible in both modes
    const args = Array.prototype.slice.call(arguments);
    const msg = format.apply(null, args);
    const out = `✅ ${msg}`;
    console.log(colorize('green', `[${timestamp()}] [SUCCESS] ${out}`));
  },

  warn: function() {
    const args = Array.prototype.slice.call(arguments);
    const msg = format.apply(null, args);
    console.log(colorize('yellow', `[${timestamp()}] [WARN] ${msg}`));
  },

  error: function() {
    const args = Array.prototype.slice.call(arguments);
    const msg = format.apply(null, args);
    console.error(colorize('red', `[${timestamp()}] [ERROR] ${msg}`));
  },

  // allow runtime change (rarely used)
  mode: LOG_MODE
};

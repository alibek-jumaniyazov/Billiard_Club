'use strict';

/**
 * Kamera yozuvchisi (sinov rejimi) — desktop qobig'i va alohida bridge agenti uchun
 * yagona kirish nuqtasi.
 */

const { CameraAgent, DEFAULT_QUOTA_BYTES, MIN_FREE_BYTES } = require('./agent');
const { CameraRecorder } = require('./recorder');
const cameraUrl = require('./camera-url');
const ffmpeg = require('./ffmpeg');
const segments = require('./segments');

module.exports = {
  CameraAgent,
  CameraRecorder,
  DEFAULT_QUOTA_BYTES,
  MIN_FREE_BYTES,
  VENDORS: cameraUrl.VENDORS,
  VENDOR_IDS: cameraUrl.VENDOR_IDS,
  normalizeCamera: cameraUrl.normalizeCamera,
  redactUrl: cameraUrl.redactUrl,
  explainError: cameraUrl.explainError,
  ffmpegMajorOf: cameraUrl.ffmpegMajorOf,
  findFfmpeg: ffmpeg.findFfmpeg,
  ffmpegVersion: ffmpeg.ffmpegVersion,
  snapshot: ffmpeg.snapshot,
  segments,
};

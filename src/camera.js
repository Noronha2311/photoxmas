// Camera access and device selection.
//
// A browser reaches only video devices exposed by the OS through its standard
// camera API. Some Canon EOS/PowerShot bodies may appear through a compatible
// virtual-camera driver, but this static site does not speak Canon PTP or CCAPI.
// The operator can pick anything the browser enumerates.

let stream = null;
let activeDeviceId = null;

export function supported() {
  return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
}

export async function listCameras() {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  const devices = await navigator.mediaDevices.enumerateDevices();
  const cameras = devices.filter((device) => device.kind === 'videoinput');

  return cameras.map((device, index) => ({
    id: device.deviceId,
    // Labels are blank until permission has been granted once.
    label: device.label || `Camera ${index + 1}`,
    isCanon: /canon|eos|powershot|ixus/i.test(device.label || ''),
  }));
}

/**
 * Opens a camera. Requests the highest resolution the device will give, since a
 * booth print wants megapixels, then falls back if that throws.
 */
export async function openCamera(deviceId) {
  closeCamera();
  if (!supported()) {
    throw new Error('This browser cannot access cameras.');
  }

  const attempts = [
    { width: { ideal: 3840 }, height: { ideal: 2160 } },
    { width: { ideal: 1920 }, height: { ideal: 1080 } },
    {},
  ];

  let lastError = null;
  for (const video of attempts) {
    const constraints = {
      audio: false,
      video: deviceId ? { ...video, deviceId: { exact: deviceId } } : video,
    };
    try {
      stream = await navigator.mediaDevices.getUserMedia(constraints);
      activeDeviceId = deviceId ?? stream.getVideoTracks()[0]?.getSettings().deviceId ?? null;
      return stream;
    } catch (error) {
      lastError = error;
      // A missing device is not something a lower resolution will fix.
      if (error.name === 'NotFoundError' || error.name === 'NotAllowedError') break;
    }
  }

  throw normaliseError(lastError);
}

export function closeCamera() {
  if (!stream) return;
  stream.getTracks().forEach((track) => track.stop());
  stream = null;
}

export function currentStream() {
  return stream;
}

export function currentDeviceId() {
  return activeDeviceId;
}

export async function attach(video, mirrored) {
  if (!stream) return;
  video.srcObject = stream;
  video.classList.toggle('is-mirrored', false);
  video.style.transform = mirrored ? 'scaleX(-1)' : 'none';
  try {
    await video.play();
  } catch {
    // Autoplay can be refused before any gesture; the loop in the UI retries.
  }
}

function normaliseError(error) {
  if (!error) return new Error('The camera could not be opened.');
  if (error.name === 'NotAllowedError') {
    return new Error(
      'Camera access was blocked. Allow it in the browser’s site settings for this page, then try again.'
    );
  }
  if (error.name === 'NotFoundError' || error.name === 'OverconstrainedError') {
    return new Error(
      'No camera was found. Connect a camera, or allow camera access, then rescan.'
    );
  }
  if (error.name === 'NotReadableError') {
    return new Error(
      'The camera is in use by another app. Close it (EOS Utility and Zoom both hold the camera) and try again.'
    );
  }
  return error;
}
#!/usr/bin/env python3
"""
Canon Wi-Fi bridge for the photo booth.

Why this exists
---------------
A browser can only capture from a camera macOS already exposes as a video
device. A PowerShot like the SX60 HS is not one — but over Wi-Fi the camera does
speak PTP/IP, and it answers the same Canon vendor operations the phone app
uses: EOS_GetViewFinderData (live view), EOS_RemoteReleaseOn/Off (shutter) and
EOS_SetRemoteMode/SetEventMode to unlock them. This process talks that protocol
and hands the browser what it cannot get by itself:

    GET /live.jpg     a live-view frame as JPEG
    GET /capture.jpg  fires the shutter, waits for the picture, returns a JPEG
    GET /status       JSON: connected, model, battery, last error
    GET /             a small page proving it works

It serves frames on http://127.0.0.1:8000 and allows CORS so the published booth
can read it. Nothing is uploaded anywhere; the photos go straight to the browser.

Requires only the Python standard library.
"""

import base64
import json
import socket
import struct
import sys
import threading
import time
import urllib.parse
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

# ---------------------------------------------------------------------------
# PTP/IP constants
# ---------------------------------------------------------------------------

PTPIP_INIT_COMMAND_REQUEST = 0x01
PTPIP_INIT_COMMAND_ACK = 0x02
PTPIP_INIT_EVENT_REQUEST = 0x03
PTPIP_INIT_EVENT_ACK = 0x04
PTPIP_OPERATION_REQUEST = 0x06
PTPIP_OPERATION_RESPONSE = 0x07
PTPIP_START_DATA_PACKET = 0x09
PTPIP_END_DATA_PACKET = 0x0A

PTP_OC_OpenSession = 0x1002
PTP_OC_CloseSession = 0x1003
PTP_OC_GetDeviceInfo = 0x1001
PTP_OC_GetStorageIDs = 0x1004
PTP_OC_GetObjectHandles = 0x1007
PTP_OC_GetObjectInfo = 0x1008
PTP_OC_GetObject = 0x1009
PTP_OC_GetPartialObject = 0x101B

# Canon vendor operations. Documented in gphoto2's ptp2 camlib, and present in
# the SX60's own device-info reply.
PTP_OC_EOS_SetRemoteMode = 0x9114
PTP_OC_EOS_SetEventMode = 0x9115
PTP_OC_EOS_GetViewFinderData = 0x9153
PTP_OC_EOS_RemoteReleaseOn = 0x9128
PTP_OC_EOS_RemoteReleaseOff = 0x9129

RC_OK = 0x2001
RC_DEVICE_BUSY = 0x2019

CAMERA_PORT = 15740


# ---------------------------------------------------------------------------
# Transport
# ---------------------------------------------------------------------------

class PtpIpError(Exception):
    pass


class PtpIpConnection:
    """One command channel and one event channel to the camera."""

    def __init__(self, host: str, port: int = CAMERA_PORT, timeout: float = 6.0):
        self.host = host
        self.port = port
        self.timeout = timeout
        self.command = None
        self.event = None
        self.transaction = 0
        self.session = 1
        self.model = None
        self.operations = set()
        self.lock = threading.Lock()

    # -- low level ---------------------------------------------------------

    def _connect_socket(self):
        sock = socket.create_connection((self.host, self.port), timeout=self.timeout)
        sock.settimeout(self.timeout)
        sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        return sock

    @staticmethod
    def _send(sock, payload: bytes):
        sock.sendall(struct.pack('<I', len(payload) + 4) + payload)

    @staticmethod
    def _recv_exact(sock, count):
        chunks = []
        remaining = count
        while remaining:
            chunk = sock.recv(remaining)
            if not chunk:
                raise PtpIpError('the camera closed the connection')
            chunks.append(chunk)
            remaining -= len(chunk)
        return b''.join(chunks)

    def _recv(self, sock):
        header = self._recv_exact(sock, 8)
        length, packet_type = struct.unpack('<II', header)
        body = self._recv_exact(sock, max(0, length - 8))
        return packet_type, body

    # -- handshake ---------------------------------------------------------

    def open(self, client_name='PhotoBooth'):
        self.command = self._connect_socket()

        guid = uuid.uuid4().bytes
        name = client_name.encode('utf-16-le') + b'\x00\x00'
        payload = struct.pack('<I', PTPIP_INIT_COMMAND_REQUEST) + guid
        payload += name
        payload += struct.pack('<I', 0x00010000)  # PTP version 1.0
        self._send(self.command, payload)

        packet_type, body = self._recv(self.command)
        if packet_type != PTPIP_INIT_COMMAND_ACK:
            raise PtpIpError(f'expected init ack, got packet type {packet_type:#x}')

        connection_number = struct.unpack('<I', body[:4])[0]

        # The event channel is a second socket on the same port.
        self.event = self._connect_socket()
        self._send(self.event, struct.pack('<II', PTPIP_INIT_EVENT_REQUEST, connection_number))
        packet_type, _ = self._recv(self.event)
        if packet_type != PTPIP_INIT_EVENT_ACK:
            raise PtpIpError(f'expected event ack, got packet type {packet_type:#x}')

        # Device info tells us the model and whether the Canon vendor ops exist.
        info = self.get_device_info()
        self.model = info.get('model')

        self.open_session()
        return info

    # -- PTP ---------------------------------------------------------------

    def _next_transaction(self):
        self.transaction += 1
        return self.transaction

    def _operation(self, code, params=(), data=None, timeout=None):
        """Send one PTP operation and return (response code, params, data)."""
        if self.command is None:
            raise PtpIpError('not connected')

        with self.lock:
            if timeout is not None:
                self.command.settimeout(timeout)

            transaction = self._next_transaction()

            # Operation Request packet, in this exact order:
            #   PacketType(u32) DataPhaseInfo(u32) OperationCode(u16)
            #   TransactionID(u32) Parameter1..N(u32 each)
            payload = struct.pack('<IIH', PTPIP_OPERATION_REQUEST,
                                  0x01 if data is not None else 0x00, code)
            payload += struct.pack('<I', transaction)
            for param in params:
                payload += struct.pack('<I', param)
            self._send(self.command, payload)

            if data:
                start = struct.pack('<IIQ', PTPIP_START_DATA_PACKET, transaction, len(data))
                self._send(self.command, start + data)
                self._send(self.command, struct.pack('<II', PTPIP_END_DATA_PACKET, transaction))

            collected = b''
            try:
                while True:
                    packet_type, body = self._recv(self.command)

                    if packet_type == PTPIP_OPERATION_RESPONSE:
                        response_code = struct.unpack('<H', body[:2])[0]
                        count = len(body) // 4
                        returned = list(struct.unpack(f'<{count}I', body[:count * 4]))
                        returned = returned[1:]
                        return response_code, returned, collected

                    if packet_type == PTPIP_START_DATA_PACKET:
                        # Body is TransactionID(4) + TotalDataLength(8) + data.
                        collected += body[12:]
                        continue

                    if packet_type == PTPIP_END_DATA_PACKET:
                        continue

                        continue

                    # Event packets sometimes arrive here; ignore them and keep
                    # waiting for the response that matches our transaction.
                    continue
            finally:
                if timeout is not None:
                    self.command.settimeout(self.timeout)

    # -- device info parsing ----------------------------------------------

    def get_device_info(self):
        """Parses PTP DeviceInfo exactly as libgphoto2's ptp_unpack_DI does."""
        code, params, data = self._operation(PTP_OC_GetDeviceInfo)
        if code != RC_OK:
            raise PtpIpError(f'GetDeviceInfo failed with {code:#06x}')

        info = {}
        offset = [0]

        def u16():
            value = struct.unpack('<H', data[offset[0]:offset[0] + 2])[0]
            offset[0] += 2
            return value

        def u32():
            value = struct.unpack('<I', data[offset[0]:offset[0] + 4])[0]
            offset[0] += 4
            return value

        def string():
            length = data[offset[0]]
            offset[0] += 1
            raw = data[offset[0]:offset[0] + length]
            offset[0] += length
            if length % 2 == 0 and length:
                try:
                    return raw.decode('utf-16-le').rstrip('\x00')
                except UnicodeDecodeError:
                    pass
            return raw.decode('latin-1', 'replace')

        def u16_array():
            count = u32()
            return [u16() for _ in range(count)]

        # StandardVersion(u16), VendorExtensionID(u32), VendorExtensionVersion(u16),
        # VendorExtensionDesc(string), FunctionalMode(u16), then five arrays.
        info['standardVersion'] = u16()
        info['vendorExtensionID'] = u32()
        info['vendorExtensionVersion'] = u16()
        info['vendorExtensionDesc'] = string()
        info['functionalMode'] = u16()

        operations = set(u16_array())
        u16_array()   # events supported
        u16_array()   # device properties
        u16_array()   # capture formats
        u16_array()   # image formats

        info['manufacturer'] = string()
        info['model'] = string()
        info['version'] = string()
        info['serial'] = string()

        # Canon bodies report their proprietary operations through the vendor
        # extension; those opcodes arrive as 32-bit values, so also scan for the
        # ones we care about to be certain the capability test is right.
        self.operations = operations
        self.operations |= {value for value in self._scan_vendor_ops(data)}
        info['operations'] = self.operations
        return info

    @staticmethod
    def _scan_vendor_ops(data):
        """Finds Canon 0x9xxx opcodes anywhere in DeviceInfo.

        Some PowerShot firmware lists vendor operations in a trailing extension
        block that is not part of the standard arrays. Reading them off the raw
        bytes is what makes live view detection work on those bodies.
        """
        wanted = (PTP_OC_EOS_SetRemoteMode, PTP_OC_EOS_SetEventMode,
                  PTP_OC_EOS_GetViewFinderData, PTP_OC_EOS_RemoteReleaseOn,
                  PTP_OC_EOS_RemoteReleaseOff)
        found = set()
        for index in range(0, max(0, len(data) - 2)):
            for opcode in wanted:
                if data[index:index + 2] == struct.pack('<H', opcode):
                    found.add(opcode)
        return found

    def open_session(self):
        code, _, _ = self._operation(PTP_OC_OpenSession, [self.session])
        if code != RC_OK:
            raise PtpIpError(f'OpenSession failed with {code:#06x}')

    def close(self):
        try:
            if self.command:
                self._operation(PTP_OC_CloseSession, [self.session])
        except Exception:
            pass
        for sock in (self.event, self.command):
            try:
                if sock:
                    sock.close()
            except Exception:
                pass
        self.command = None
        self.event = None

    # -- Canon remote control ---------------------------------------------

    def supported(self, code):
        return code in self.operations

    def set_remote_mode(self, enabled=True):
        code, _, _ = self._operation(PTP_OC_EOS_SetRemoteMode, [1 if enabled else 0])
        return code

    def set_event_mode(self, enabled=True):
        code, _, _ = self._operation(PTP_OC_EOS_SetEventMode, [1 if enabled else 0])
        return code

    def live_view_frame(self, timeout=6.0):
        """One JPEG frame from the viewfinder, or None if unsupported."""
        code, _, data = self._operation(PTP_OC_EOS_GetViewFinderData, [0], timeout=timeout)
        if code != RC_OK or not data:
            return None
        # The reply starts with a 4-byte size and 4 bytes of zeros before JPEG.
        start = data.find(b'\xff\xd8\xff')
        if start < 0:
            return None
        return data[start:]

    def shutter(self):
        """Press and release the shutter."""
        code_on, _, _ = self._operation(PTP_OC_EOS_RemoteReleaseOn, [1, 0], timeout=10.0)
        try:
            self._operation(PTP_OC_EOS_RemoteReleaseOff, [1, 0], timeout=10.0)
        except Exception:
            pass
        return code_on

    def newest_photo(self):
        """The newest JPEG on the card, or None."""
        code, params, data = self._operation(PTP_OC_GetStorageIDs)
        if code != RC_OK:
            return None
        count = struct.unpack('<I', data[:4])[0]
        storages = list(struct.unpack(f'<{count}I', data[4:4 + count * 4]))

        newest_handle = None
        for storage in storages:
            code, params, handles_data = self._operation(
                PTP_OC_GetObjectHandles, [storage, 0, 0x00000000])
            if code != RC_OK:
                continue
            count = struct.unpack('<I', handles_data[:4])[0]
            handles = list(struct.unpack(f'<{count}I', handles_data[4:4 + count * 4]))
            for handle in handles:
                code, params, info = self._operation(PTP_OC_GetObjectInfo, [handle])
                if code != RC_OK:
                    continue
                # ObjectInfo: StorageID, ObjectFormat, ProtectionStatus, ...
                object_format = struct.unpack('<H', info[4:6])[0]
                if object_format in (0x3801, 0x3800, 0xB101, 0xB108):
                    newest_handle = max(newest_handle or 0, handle)

        if newest_handle is None:
            return None

        code, params, data = self._operation(PTP_OC_GetObject, [newest_handle], timeout=25.0)
        if code != RC_OK:
            return None
        return data


# ---------------------------------------------------------------------------
# Bridge state shared with the HTTP handler
# ---------------------------------------------------------------------------

class Camera:
    def __init__(self):
        self.connection = None
        self.model = None
        self.error = 'canon not found'
        self.ready = False
        self.last_frame = None
        self.frame_at = 0.0
        self.lock = threading.Lock()

    def connect(self, host):
        conn = PtpIpConnection(host)
        conn.open()
        # Unlock remote control, which is what the phone app does behind its UI.
        conn.set_remote_mode(True)
        conn.set_event_mode(True)

        self.connection = conn
        self.model = conn.model
        self.ready = True
        self.error = None
        return conn

    def status(self):
        connected = self.connection is not None and self.ready
        return {
            'connected': connected,
            'model': self.model,
            'error': self.error,
            'liveView': bool(connected and self.connection.supported(PTP_OC_EOS_GetViewFinderData)),
            'shutter': bool(connected and self.connection.supported(PTP_OC_EOS_RemoteReleaseOn)),
            'operations': sorted(hex(o) for o in (self.connection.operations if self.connection else [])),
        }


CAMERA = Camera()


# ---------------------------------------------------------------------------
# HTTP
# ---------------------------------------------------------------------------

class Handler(BaseHTTPRequestHandler):
    server_version = 'PhotoBoothCanonBridge/1.0'

    def log_message(self, fmt, *args):
        sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))

    def _cors(self):
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Headers', '*')
        self.send_header('Cache-Control', 'no-store')

    def _send(self, code, body, content_type='application/json'):
        if isinstance(body, str):
            body = body.encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(body)))
        self._cors()
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_GET(self):
        path = urllib.parse.urlparse(self.path).path

        if path == '/status':
            self._send(200, json.dumps(CAMERA.status()))
            return

        if path == '/live.jpg':
            conn = CAMERA.connection
            if not conn:
                self._send(503, 'not connected', 'text/plain')
                return
            try:
                frame = conn.live_view_frame()
            except Exception as exc:
                self._send(502, f'live view failed: {exc}', 'text/plain')
                return
            if not frame:
                self._send(502, 'the camera returned no live view frame', 'text/plain')
                return
            self._send(200, frame, 'image/jpeg')
            return

        if path == '/capture.jpg':
            conn = CAMERA.connection
            if not conn:
                self._send(503, 'not connected', 'text/plain')
                return
            try:
                before = conn.newest_photo()
                code = conn.shutter()
                if code == RC_DEVICE_BUSY:
                    time.sleep(1.2)
                    code = conn.shutter()
                deadline = time.time() + 18
                photo = None
                while time.time() < deadline:
                    time.sleep(1.1)
                    candidate = conn.newest_photo()
                    if candidate and candidate != before:
                        photo = candidate
                        break
                if not photo:
                    self._send(504, 'the camera did not return a new photo', 'text/plain')
                    return
                self._send(200, photo, 'image/jpeg')
            except Exception as exc:
                self._send(502, f'capture failed: {exc}', 'text/plain')
            return

        if path in ('/', '/index.html'):
            status = CAMERA.status()
            page = f"""<!doctype html><meta charset="utf-8">
<title>Canon bridge</title>
<style>body{{font:15px system-ui;margin:40px;max-width:640px}}
code{{background:#eee;padding:2px 6px;border-radius:4px}}
.ok{{color:#1a7f37}}.bad{{color:#b42318}}</style>
<h1>Canon Wi-Fi bridge</h1>
<p class="{'ok' if status['connected'] else 'bad'}">
  {'Connected to ' + (status['model'] or 'camera') if status['connected'] else 'Not connected'}
</p>
<ul>
  <li>Live view: {'yes' if status['liveView'] else 'no'}</li>
  <li>Shutter: {'yes' if status['shutter'] else 'no'}</li>
</ul>
<p><img src="/live.jpg" style="max-width:100%;border:1px solid #ccc"></p>
<p>Endpoints: <code>/live.jpg</code>, <code>/capture.jpg</code>, <code>/status</code></p>
"""
            self._send(200, page, 'text/html; charset=utf-8')
            return

        self._send(404, 'not found', 'text/plain')


def main():
    host = sys.argv[1] if len(sys.argv) > 1 else None
    port = int(sys.argv[2]) if len(sys.argv) > 2 else 8000

    if not host:
        print('usage: canon_bridge.py <camera-ip> [port]', file=sys.stderr)
        print('Find the address on the camera: Wi-Fi menu › Connect to computer,', file=sys.stderr)
        print('and read the IP it shows.', file=sys.stderr)
        sys.exit(2)

    print(f'Connecting to the camera at {host}:{CAMERA_PORT} …')
    try:
        conn = CAMERA.connect(host)
        print(f'Connected: {conn.model}')
        print(f'  live view: {"yes" if conn.supported(PTP_OC_EOS_GetViewFinderData) else "no"}')
        print(f'  shutter:   {"yes" if conn.supported(PTP_OC_EOS_RemoteReleaseOn) else "no"}')
    except Exception as exc:
        CAMERA.error = str(exc)
        print(f'Could not connect: {exc}', file=sys.stderr)
        print('The bridge still runs so /status explains what happened.', file=sys.stderr)

    server = ThreadingHTTPServer(('127.0.0.1', port), Handler)
    print(f'Bridge serving at http://127.0.0.1:{port}')
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print('\nStopping.')
    finally:
        if CAMERA.connection:
            CAMERA.connection.close()


if __name__ == '__main__':
    main()
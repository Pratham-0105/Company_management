import { io, type Socket } from "socket.io-client";
import { API_BASE, IS_DESKTOP, getDesktopToken } from "./api";

let socket: Socket | null = null;
export function getSocket(): Socket {
  if (!socket) {
    socket = io(API_BASE || undefined, {
      withCredentials: true,
      transports: ["websocket", "polling"],
      autoConnect: false,
      reconnection: true,
      reconnectionAttempts: 10,
      // Desktop webviews authenticate the socket handshake with the Bearer token (re-read on every (re)connect).
      auth: IS_DESKTOP ? (cb) => cb({ token: getDesktopToken() ?? undefined }) : undefined,
    });
  }
  return socket;
}
export function connectSocket() {
  const s = getSocket();
  if (!s.connected) s.connect();
  return s;
}
export function disconnectSocket() {
  socket?.disconnect();
}

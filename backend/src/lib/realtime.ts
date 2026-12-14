import type { Server } from "socket.io";
let io: Server | null = null;
export const setIo = (s: Server) => { io = s; };
export const getIo = () => io;
export function emitToUser(userId: string, event: string, payload: unknown) { io?.to(`user:${userId}`).emit(event, payload); }
export function emitToRoom(room: string, event: string, payload: unknown) { io?.to(room).emit(event, payload); }

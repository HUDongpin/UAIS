import { createLiveHandler } from "@/lib/classroom-live/handler";

export const runtime = "nodejs";
const handler = createLiveHandler();
export const GET = handler;
export const POST = handler;

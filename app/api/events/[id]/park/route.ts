import { NextRequest } from "next/server";
import { handle } from "@/lib/api";
import { parkEvent } from "@/lib/store";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const { attendantId, location } = await req.json();
  return handle(() => ({ event: parkEvent(params.id, attendantId, location) }));
}

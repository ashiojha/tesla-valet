import { NextRequest } from "next/server";
import { handle } from "@/lib/api";
import { cancelEvent } from "@/lib/store";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const { attendantId } = await req.json();
  return handle(() => ({ event: cancelEvent(params.id, attendantId) }));
}

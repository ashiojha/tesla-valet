import { handle } from "@/lib/api";
import { requestReturn } from "@/lib/store";

export const dynamic = "force-dynamic";

export function POST(_req: Request, { params }: { params: { id: string } }) {
  return handle(() => ({ event: requestReturn(params.id) }));
}

import { handle } from "@/lib/api";
import { getCar, getEmployee, getEvent } from "@/lib/store";

export const dynamic = "force-dynamic";

export function GET(_req: Request, { params }: { params: { id: string } }) {
  return handle(() => {
    const event = getEvent(params.id);
    const car = getCar(event.carId);
    const employee = getEmployee(event.employeeId);
    return { event, car, employee };
  });
}

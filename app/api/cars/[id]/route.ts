import { handle } from "@/lib/api";
import { activeEventForCar, getCar, getEmployee } from "@/lib/store";

export const dynamic = "force-dynamic";

export function GET(_req: Request, { params }: { params: { id: string } }) {
  return handle(() => {
    const car = getCar(params.id);
    const employee = getEmployee(car.employeeId);
    const activeEvent = activeEventForCar(car.id) ?? null;
    return { car, employee, activeEvent };
  });
}

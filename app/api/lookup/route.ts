import { NextRequest } from "next/server";
import { handle } from "@/lib/api";
import { activeEventForCar, findCarByPlateAndEmployee, getEmployee } from "@/lib/store";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const { plate, employeeId } = await req.json();
  return handle(() => {
    const car = findCarByPlateAndEmployee(plate, employeeId);
    const employee = getEmployee(car.employeeId);
    const activeEvent = activeEventForCar(car.id) ?? null;
    return { car, employee, activeEvent };
  });
}

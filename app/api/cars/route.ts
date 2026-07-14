import { NextRequest } from "next/server";
import { handle } from "@/lib/api";
import { activeEventForCar, listCarsForEmployee } from "@/lib/store";

export const dynamic = "force-dynamic";

export function GET(req: NextRequest) {
  return handle(() => {
    const employeeId = req.nextUrl.searchParams.get("employeeId") ?? "emp_001";
    const cars = listCarsForEmployee(employeeId).map((car) => ({
      ...car,
      activeEvent: activeEventForCar(car.id) ?? null,
    }));
    return { cars };
  });
}

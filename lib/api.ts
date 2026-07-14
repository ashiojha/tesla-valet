// lib/api.ts
// One tiny helper so every route handler stays a few lines long and every
// error response has the same shape: { error, message, event? }.

import { NextResponse } from "next/server";
import { StoreError } from "./store";

export function handle(fn: () => unknown): NextResponse {
  try {
    const result = fn();
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof StoreError) {
      return NextResponse.json(
        { error: err.code, message: err.message, event: err.event ?? undefined },
        { status: err.httpStatus },
      );
    }
    console.error(err);
    return NextResponse.json(
      { error: "internal", message: "Unexpected server error." },
      { status: 500 },
    );
  }
}

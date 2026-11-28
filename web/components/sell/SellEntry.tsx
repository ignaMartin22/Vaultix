"use client";

import { useSearchParams } from "next/navigation";

import { parseSaleCategory } from "@/lib/sell";

import { CategoryPicker } from "./CategoryPicker";
import { Cs2SellFlow } from "./Cs2SellFlow";
import { SellFlow } from "./SellFlow";

/** `/sell`: the category comes from `?category=`; without one, ask first (06 W-11). */
export function SellEntry() {
  const category = parseSaleCategory(useSearchParams().get("category"));
  if (category === "physical") return <SellFlow />;
  if (category === "cs2") return <Cs2SellFlow />;
  return <CategoryPicker />;
}

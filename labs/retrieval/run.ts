import { cases } from "../../tests/fixtures/context/f2.ts";
import { compare } from "./compare.ts";

/** Redirect stdout only to a private report location; includes synthetic evidence text. */
console.log(JSON.stringify(compare(cases, 20), null, 2));

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const candidates = [
  join(
    "node_modules",
    "expo",
    "node_modules",
    "expo-modules-jsi",
    "apple",
    "Sources",
    "ExpoModulesJSI",
    "Coding",
    "JavaScriptCodable+Date.swift",
  ),
  join(
    "node_modules",
    "expo-modules-jsi",
    "apple",
    "Sources",
    "ExpoModulesJSI",
    "Coding",
    "JavaScriptCodable+Date.swift",
  ),
];

let found = 0;

for (const path of candidates) {
  if (!existsSync(path)) continue;

  found += 1;
  const source = readFileSync(path, "utf8");
  const patched = source.replace(
    "abs(milliseconds) <= maxJavaScriptDateMilliseconds",
    "milliseconds.magnitude <= maxJavaScriptDateMilliseconds",
  );

  if (patched !== source) {
    writeFileSync(path, patched);
    console.log(`[postinstall] Patched Swift 6.2 Date compatibility in ${path}`);
  } else if (source.includes("milliseconds.magnitude <= maxJavaScriptDateMilliseconds")) {
    console.log(`[postinstall] Swift 6.2 Date compatibility already present in ${path}`);
  } else {
    throw new Error(`Unexpected expo-modules-jsi Date source in ${path}`);
  }
}

if (found === 0) {
  throw new Error("expo-modules-jsi Date source was not found after npm install");
}

// Expo UI's SwiftUI BottomSheet unmounts its content in the native onDismiss
// callback. For a swipe-down, SwiftUI sends that callback when the finger
// lifts, while the sheet is still sliding away, so the sheet emptied and
// vanished halfway down. Keep the content until the slide is over.
const bottomSheetPath = join(
  "node_modules",
  "@expo",
  "ui",
  "src",
  "swift-ui",
  "BottomSheet",
  "index.tsx",
);

if (!existsSync(bottomSheetPath)) {
  throw new Error("@expo/ui BottomSheet source was not found after npm install");
}

const bottomSheetSource = readFileSync(bottomSheetPath, "utf8");
const bottomSheetAlreadyPatched = bottomSheetSource.includes("presentedRef.current = props.isPresented;");
let bottomSheetPatched = bottomSheetAlreadyPatched ? bottomSheetSource : bottomSheetSource.replace(
  "import { useState, type ComponentType, type ReactNode } from 'react';",
  "import { useRef, useState, type ComponentType, type ReactNode } from 'react';",
);
bottomSheetPatched = bottomSheetAlreadyPatched ? bottomSheetPatched : bottomSheetPatched.replace(
  `  const [isMounted, setIsMounted] = useState(props.isPresented);
`,
  `  const [isMounted, setIsMounted] = useState(props.isPresented);
  const presentedRef = useRef(props.isPresented);
  presentedRef.current = props.isPresented;
`,
);
bottomSheetPatched = bottomSheetAlreadyPatched ? bottomSheetPatched : bottomSheetPatched.replace(
  `      onDismiss={() => {
        setIsMounted(false);
        onDismiss?.();
      }}>`,
  `      onDismiss={() => {
        // Tempo: a swipe-down reports dismissal while the sheet still slides.
        setTimeout(() => {
          if (!presentedRef.current) setIsMounted(false);
        }, 800);
        onDismiss?.();
      }}>`,
);

const bottomSheetPatchApplied =
  bottomSheetPatched.includes("presentedRef.current = props.isPresented;")
  && bottomSheetPatched.includes("if (!presentedRef.current) setIsMounted(false);")
  && bottomSheetPatched.includes("import { useRef, useState,");

if (!bottomSheetPatchApplied) {
  throw new Error(`Unexpected @expo/ui BottomSheet source in ${bottomSheetPath}`);
}

if (bottomSheetPatched !== bottomSheetSource) {
  writeFileSync(bottomSheetPath, bottomSheetPatched);
  console.log(`[postinstall] Kept BottomSheet content through the dismissal slide in ${bottomSheetPath}`);
} else {
  console.log(`[postinstall] BottomSheet dismissal already patched in ${bottomSheetPath}`);
}

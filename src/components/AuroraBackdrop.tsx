"use client";

import SoftAurora from "@/components/reactbits/SoftAurora";

/**
 * AURORA INTENSITY TUNING KNOBS:
 * - SoftAurora `opacity`: 0.35 (very gentle) .. 0.85 (vivid) [currently 0.65]
 * - SoftAurora `brightness`: 0.85 .. 1.30 [currently 1.08]
 * - Veil overlay below: increase rgba white opacity (e.g. 0.35 -> 0.55) to tone down colors further
 */
export function AuroraBackdrop() {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0 overflow-hidden bg-[#f4f8fc]"
    >
      {/* Subtle ambient aurora wash for instant first paint */}
      <div
        className="absolute inset-0"
        style={{
          background:
            "radial-gradient(ellipse 70% 55% at 15% 22%, rgba(56, 189, 248, 0.26), transparent 65%), radial-gradient(ellipse 65% 55% at 85% 26%, rgba(129, 140, 248, 0.22), transparent 65%), radial-gradient(ellipse 75% 55% at 50% 78%, rgba(45, 212, 191, 0.2), transparent 65%)",
        }}
      />

      {/* Flowing React Bits WebGL Soft Aurora ribbons */}
      <div className="absolute -inset-6 opacity-100 blur-[18px]">
        <SoftAurora
          lightMode={true}
          speed={0.42}
          scale={1.25}
          brightness={1.08}
          color1="#0ea5e9"
          color2="#6366f1"
          noiseFrequency={2.0}
          noiseAmplitude={1.05}
          bandHeight={0.5}
          bandSpread={0.62}
          layerOffset={0.32}
          spectrum={0.78}
          enableMouseInteraction={true}
          mouseInfluence={0.2}
          clickPulse={false}
          opacity={0.65}
        />
      </div>

      {/* Balanced daylight veil so foreground ink stays crisp and legible */}
      <div
        className="absolute inset-0"
        style={{
          background:
            "radial-gradient(circle at 50% 35%, rgba(255, 255, 255, 0.28), rgba(248, 250, 252, 0.44) 85%)",
        }}
      />
    </div>
  );
}

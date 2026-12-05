"use client";

import { useRef, useState, type PointerEvent } from "react";
import { clampInputVector, type Vector } from "../../lib/world/physics";

const PAD_RADIUS_PX = 56;
const KNOB_TRAVEL_PX = 40;

interface VirtualJoystickProps {
  readonly onChange: (vector: Vector) => void;
}

export function VirtualJoystick({ onChange }: VirtualJoystickProps) {
  const padRef = useRef<HTMLDivElement | null>(null);
  const activePointerRef = useRef<number | null>(null);
  const [knob, setKnob] = useState<Vector>({ x: 0, y: 0 });

  const update = (event: PointerEvent<HTMLDivElement>): void => {
    const pad = padRef.current;
    if (pad === null) {
      return;
    }
    const bounds = pad.getBoundingClientRect();
    const vector = clampInputVector(
      (event.clientX - (bounds.left + bounds.width / 2)) / KNOB_TRAVEL_PX,
      (event.clientY - (bounds.top + bounds.height / 2)) / KNOB_TRAVEL_PX,
    );
    setKnob(vector);
    onChange(vector);
  };

  const release = (event: PointerEvent<HTMLDivElement>): void => {
    if (activePointerRef.current !== event.pointerId) {
      return;
    }
    activePointerRef.current = null;
    setKnob({ x: 0, y: 0 });
    onChange({ x: 0, y: 0 });
  };

  return (
    <div
      ref={padRef}
      aria-hidden="true"
      onPointerDown={(event) => {
        if (activePointerRef.current !== null) {
          return;
        }
        activePointerRef.current = event.pointerId;
        event.currentTarget.setPointerCapture(event.pointerId);
        update(event);
      }}
      onPointerMove={(event) => {
        if (activePointerRef.current === event.pointerId) {
          update(event);
        }
      }}
      onPointerUp={release}
      onPointerCancel={release}
      className="pointer-events-auto relative flex touch-none select-none items-center justify-center rounded-full border border-asap/30 bg-arang/45"
      style={{ width: PAD_RADIUS_PX * 2, height: PAD_RADIUS_PX * 2 }}
    >
      <span
        className="block h-14 w-14 rounded-full border-2 border-asap/80 bg-asap/90"
        style={{ transform: `translate(${knob.x * KNOB_TRAVEL_PX}px, ${knob.y * KNOB_TRAVEL_PX}px)` }}
      />
    </div>
  );
}

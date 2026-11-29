"use client";

import { useEffect, useRef } from "react";
import { motionSamples, type MotionPreset } from "@/lib/slicer/animator";

export function MotionPreview({ src, alt, motion }: { src?: string; alt: string; motion: MotionPreset }) {
  const image = useRef<HTMLImageElement>(null);
  useEffect(() => {
    if (!image.current || motion === 'none' || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const samples = motionSamples(motion);
    const cycle = samples.reduce((sum, frame) => sum + frame.delayCs, 0);
    const keys = samples.map(frame => ({ offset: frame.startCs / cycle, easing: 'steps(1, end)',
      transform: `translate(${frame.tx * 100}%,${frame.ty * 100}%) rotate(${frame.rotRad}rad) scale(${frame.scaleX},${frame.scaleY})` }));
    const animation = image.current.animate([...keys, { ...keys[0], offset: 1 }], { duration: cycle * 10, iterations: Infinity });
    return () => animation.cancel();
  }, [motion]);
  return <img ref={image} src={src} alt={alt} className="h-full w-full object-contain" />;
}

import { Image } from "expo-image";
import type { RefObject } from "react";
import { useLayoutEffect, useRef, useState } from "react";
import {
  PanResponder,
  StyleSheet,
  View,
  type HostInstance,
} from "react-native";
import Svg, { Path } from "react-native-svg";

import { colors, radii } from "@/theme";

import { strokeToPath, type DrawingPoint, type Stroke } from "./strokes";

type DrawingCanvasProps = {
  width: number;
  height: number;
  aspectRatio: number;
  backgroundUri: string | null;
  color: string;
  strokeWidth: number;
  strokes: Stroke[];
  captureViewRef: RefObject<HostInstance | null>;
  onImageLoad: (width: number, height: number) => void;
  onStartStroke: () => boolean;
  onAddPoint: (currentPoints: number) => boolean;
  onFinishStroke: (stroke: Stroke) => void;
  onDrawingActive: (active: boolean) => void;
};

function normalizedPoint(
  x: number,
  y: number,
  width: number,
  height: number,
): DrawingPoint {
  return {
    x: Math.max(0, Math.min(1, x / width)),
    y: Math.max(0, Math.min(1, y / height)),
  };
}

export function DrawingCanvas({
  width,
  height,
  aspectRatio,
  backgroundUri,
  color,
  strokeWidth,
  strokes,
  captureViewRef,
  onImageLoad,
  onStartStroke,
  onAddPoint,
  onFinishStroke,
  onDrawingActive,
}: DrawingCanvasProps) {
  const [activeStroke, setActiveStroke] = useState<Stroke | null>(null);
  const activeStrokeRef = useRef<Stroke | null>(null);
  const callbacks = useRef({
    color,
    strokeWidth,
    width,
    height,
    onStartStroke,
    onAddPoint,
    onFinishStroke,
    onDrawingActive,
  });
  // Keep the latest props for the stable pan handlers.
  useLayoutEffect(() => {
    callbacks.current = {
      color,
      strokeWidth,
      width,
      height,
      onStartStroke,
      onAddPoint,
      onFinishStroke,
      onDrawingActive,
    };
  });

  // Handlers only touch refs on touch events, never during render.
  // eslint-disable-next-line react-hooks/refs
  const [panResponder] = useState(() => {
    const finishStroke = () => {
      const active = activeStrokeRef.current;
      if (active) {
        callbacks.current.onFinishStroke(active);
        activeStrokeRef.current = null;
        setActiveStroke(null);
        callbacks.current.onDrawingActive(false);
      }
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (event) => {
        if (!callbacks.current.onStartStroke()) {
          return;
        }
        const point = normalizedPoint(
          event.nativeEvent.locationX,
          event.nativeEvent.locationY,
          callbacks.current.width,
          callbacks.current.height,
        );
        const stroke: Stroke = {
          color: callbacks.current.color,
          width: callbacks.current.strokeWidth,
          points: [point],
        };
        activeStrokeRef.current = stroke;
        setActiveStroke(stroke);
        callbacks.current.onDrawingActive(true);
      },
      onPanResponderMove: (event) => {
        const active = activeStrokeRef.current;
        if (!active) {
          return;
        }
        const point = normalizedPoint(
          event.nativeEvent.locationX,
          event.nativeEvent.locationY,
          callbacks.current.width,
          callbacks.current.height,
        );
        const previous = active.points[active.points.length - 1];
        if (!previous) {
          return;
        }
        const dx = (point.x - previous.x) * callbacks.current.width;
        const dy = (point.y - previous.y) * callbacks.current.height;
        if (
          dx * dx + dy * dy < 9 ||
          !callbacks.current.onAddPoint(active.points.length)
        ) {
          return;
        }
        const next = { ...active, points: [...active.points, point] };
        activeStrokeRef.current = next;
        setActiveStroke(next);
      },
      onPanResponderRelease: () => finishStroke(),
      onPanResponderTerminate: () => finishStroke(),
    });
  });

  const visibleStrokes = activeStroke ? [...strokes, activeStroke] : strokes;

  return (
    <View
      style={[styles.canvas, { width, height, aspectRatio }]}
      testID="drawing-canvas"
    >
      {backgroundUri ? (
        <Image
          contentFit="fill"
          onLoad={(event) => {
            const imageWidth = event.source.width;
            const imageHeight = event.source.height;
            if (imageWidth > 0 && imageHeight > 0) {
              onImageLoad(imageWidth, imageHeight);
            }
          }}
          source={{ uri: backgroundUri }}
          style={StyleSheet.absoluteFill}
        />
      ) : null}
      <View
        collapsable={false}
        ref={captureViewRef}
        style={[
          StyleSheet.absoluteFill,
          { backgroundColor: backgroundUri ? "transparent" : colors.white },
        ]}
        {...panResponder.panHandlers}
      >
        <Svg
          height="100%"
          pointerEvents="none"
          viewBox={`0 0 ${width} ${height}`}
          width="100%"
        >
          {visibleStrokes.map((stroke, index) => (
            <Path
              key={`${index}-${stroke.color}`}
              d={strokeToPath(stroke, width, height)}
              fill="none"
              stroke={stroke.color}
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={stroke.width * width}
            />
          ))}
        </Svg>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  canvas: {
    alignSelf: "center",
    overflow: "hidden",
    borderRadius: radii.md,
    backgroundColor: colors.white,
  },
});

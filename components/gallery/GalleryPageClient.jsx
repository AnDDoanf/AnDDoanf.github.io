"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";

import { useI18n } from "@/components/i18n/I18nProvider";

const FALLBACK_POINTS = [
  { mapX: 35, mapY: 43, labelX: 16, labelY: 22 },
  { mapX: 65, mapY: 48, labelX: 78, labelY: 24 },
  { mapX: 44, mapY: 64, labelX: 22, labelY: 74 },
  { mapX: 72, mapY: 66, labelX: 78, labelY: 74 },
];
const MAP_WIDTH = 2400;
const MAP_HEIGHT = 1100;
const MAP_ART_MAX_WIDTH = 1120;
const MAP_ART_ASPECT_RATIO = 1025 / 483;
const MAP_ART_VERTICAL_OFFSET = 0.44;
const MAP_ART_MAX_VIEWPORT_HEIGHT = 0.67;
const LABEL_DRAG_GAP = 20;
const MAP_GEO_BOUNDS = {
  west: -172,
  east: 188,
  // The dotted world map SVG uses a Miller cylindrical projection spanning ~83°N to 56°S.
  north: 83,
  south: -56,
  svgLeft: 0,
  svgRight: 1,
  svgTop: 0,
  svgBottom: 1,
};

function clampPan(position, viewportWidth, viewportHeight) {
  function clampAxis(value, viewportSize, worldSize) {
    const travel = Math.max(0, (worldSize - viewportSize) / 2);
    return Math.min(travel, Math.max(-travel, value));
  }
  return {
    x: clampAxis(position.x, viewportWidth, MAP_WIDTH),
    y: clampAxis(position.y, viewportHeight, MAP_HEIGHT),
  };
}

function clampPercent(value, fallback) {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(96, Math.max(4, value));
}

function millerY(latitude) {
  const radians = (latitude * Math.PI) / 180;
  return 1.25 * Math.log(Math.tan(Math.PI / 4 + 0.4 * radians));
}

function projectCoordinates(latitude, longitude) {
  const boundedLatitude = Math.min(MAP_GEO_BOUNDS.north, Math.max(MAP_GEO_BOUNDS.south, latitude));
  const boundedLongitude = Math.min(MAP_GEO_BOUNDS.east, Math.max(MAP_GEO_BOUNDS.west, longitude));
  const longitudeRatio = (boundedLongitude - MAP_GEO_BOUNDS.west)
    / (MAP_GEO_BOUNDS.east - MAP_GEO_BOUNDS.west);
  const northY = millerY(MAP_GEO_BOUNDS.north);
  const southY = millerY(MAP_GEO_BOUNDS.south);
  const latitudeRatio = (northY - millerY(boundedLatitude)) / (northY - southY);

  return {
    mapX: (MAP_GEO_BOUNDS.svgLeft
      + longitudeRatio * (MAP_GEO_BOUNDS.svgRight - MAP_GEO_BOUNDS.svgLeft)) * 100,
    mapY: (MAP_GEO_BOUNDS.svgTop
      + latitudeRatio * (MAP_GEO_BOUNDS.svgBottom - MAP_GEO_BOUNDS.svgTop)) * 100,
  };
}

function getMapArtSize(viewportHeight) {
  const width = Math.min(
    MAP_ART_MAX_WIDTH,
    viewportHeight * MAP_ART_MAX_VIEWPORT_HEIGHT * MAP_ART_ASPECT_RATIO,
  );
  return { width, height: width / MAP_ART_ASPECT_RATIO };
}

function getPinWorldPosition(point, artSize) {
  const left = (MAP_WIDTH - artSize.width) / 2;
  const top = MAP_HEIGHT / 2 - artSize.height * MAP_ART_VERTICAL_OFFSET;
  return {
    x: left + (point.mapX / 100) * artSize.width + point.mapOffsetX,
    y: top + (point.mapY / 100) * artSize.height + point.mapOffsetY,
  };
}

function getGalleryPoint(gallery, index) {
  const fallback = FALLBACK_POINTS[index % FALLBACK_POINTS.length];
  const hasCoordinates = Number.isFinite(gallery.latitude) && Number.isFinite(gallery.longitude);
  const projected = hasCoordinates
    ? projectCoordinates(gallery.latitude, gallery.longitude)
    : null;
  return {
    mapX: clampPercent(projected?.mapX ?? gallery.mapX, fallback.mapX),
    mapY: clampPercent(projected?.mapY ?? gallery.mapY, fallback.mapY),
    mapOffsetX: gallery.mapOffsetX || 0,
    mapOffsetY: gallery.mapOffsetY || 0,
    labelX: clampPercent(gallery.labelX, fallback.labelX),
    labelY: clampPercent(gallery.labelY, fallback.labelY),
  };
}

function groupGalleriesByLocation(galleries, fallbackLocation) {
  const groupsMap = new Map();

  galleries.forEach((gallery, index) => {
    const rawLocation = typeof gallery.location === "string" ? gallery.location.trim() : "";
    const displayLocation = rawLocation || fallbackLocation;
    const key = displayLocation.toLowerCase();

    if (!groupsMap.has(key)) {
      groupsMap.set(key, {
        id: key,
        location: displayLocation,
        galleries: [],
        sumMapX: 0,
        sumMapY: 0,
        sumOffsetX: 0,
        sumOffsetY: 0,
        sumLabelX: 0,
        sumLabelY: 0,
      });
    }

    const group = groupsMap.get(key);
    const point = getGalleryPoint(gallery, index);
    group.galleries.push(gallery);
    group.sumMapX += point.mapX;
    group.sumMapY += point.mapY;
    group.sumOffsetX += point.mapOffsetX;
    group.sumOffsetY += point.mapOffsetY;
    group.sumLabelX += point.labelX;
    group.sumLabelY += point.labelY;
  });

  return Array.from(groupsMap.values())
    .map((group) => {
      const count = group.galleries.length;
      return {
        id: group.id,
        location: group.location,
        galleries: group.galleries,
        point: {
          mapX: group.sumMapX / count,
          mapY: group.sumMapY / count,
          mapOffsetX: 0,
          mapOffsetY: 0,
          labelX: clampPercent(group.sumLabelX / count, 50),
          labelY: clampPercent(group.sumLabelY / count, 50),
        },
      };
    })
    .sort((left, right) => {
      if (right.galleries.length !== left.galleries.length) {
        return right.galleries.length - left.galleries.length;
      }
      return left.location.localeCompare(right.location);
    });
}

function getFloatingLabelPositions(locationGroups, pan, viewport) {
  if (!viewport.width || !viewport.height) {
    return locationGroups.map(() => ({ x: 0, y: 0 }));
  }

  const isCompact = viewport.width <= 768;
  const panDeltaX = pan.x;
  const panDeltaY = pan.y;
  const labelWidth = isCompact ? 116 : 152;
  const labelHeight = isCompact ? 34 : 40;
  const halfWidth = labelWidth / 2;
  const halfHeight = labelHeight / 2;
  const edgeGap = isCompact ? 12 : 18;
  const topGap = isCompact ? 16 : 22;
  const bottomGap = isCompact ? 56 : 56;
  const collisionGap = isCompact ? 16 : 26;
  const placed = [];

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function overlaps(candidate) {
    return placed.some((other) => (
      Math.abs(candidate.x - other.x) < labelWidth + collisionGap
      && Math.abs(candidate.y - other.y) < labelHeight + collisionGap
    ));
  }

  return locationGroups.map(({ point }, index) => {
    const rangeX = Math.min(
      isCompact ? 110 : 240,
      Math.max(isCompact ? 64 : 120, viewport.width * (0.12 + (index % 3) * 0.02)),
    );
    const rangeY = Math.min(
      isCompact ? 96 : 180,
      Math.max(isCompact ? 56 : 84, viewport.height * (0.1 + (index % 2) * 0.025)),
    );
    const factorX = 0.34 + ((index * 37) % 5) * 0.055;
    const factorY = 0.3 + ((index * 29) % 5) * 0.05;
    const baseX = (point.labelX / 100) * viewport.width;
    const baseY = (point.labelY / 100) * viewport.height;
    const viewportMinX = halfWidth + edgeGap;
    const viewportMaxX = Math.max(viewportMinX, viewport.width - halfWidth - edgeGap);
    const viewportMinY = halfHeight + topGap;
    const viewportMaxY = Math.max(viewportMinY, viewport.height - halfHeight - bottomGap);
    const minX = Math.max(viewportMinX, baseX - rangeX);
    const maxX = Math.min(viewportMaxX, baseX + rangeX);
    const minY = Math.max(viewportMinY, baseY - rangeY);
    const maxY = Math.min(viewportMaxY, baseY + rangeY);
    const target = {
      x: clamp(baseX + panDeltaX * factorX, minX, maxX),
      y: clamp(baseY + panDeltaY * factorY, minY, maxY),
    };
    const candidates = [target];

    for (let radius = 18; radius <= Math.max(rangeX, rangeY) * 2.4; radius += 18) {
      const steps = Math.max(8, Math.ceil((Math.PI * 2 * radius) / 26));
      for (let step = 0; step < steps; step += 1) {
        const angle = (step / steps) * Math.PI * 2;
        candidates.push({
          x: clamp(target.x + Math.cos(angle) * radius, viewportMinX, viewportMaxX),
          y: clamp(target.y + Math.sin(angle) * radius, viewportMinY, viewportMaxY),
        });
      }
    }

    let position = candidates.find((candidate) => !overlaps(candidate));

    if (!position) {
      const fallback = [];
      for (let y = viewportMinY; y <= viewportMaxY; y += labelHeight + collisionGap) {
        for (let x = viewportMinX; x <= viewportMaxX; x += labelWidth + collisionGap) {
          fallback.push({ x, y });
        }
      }
      fallback.sort((left, right) => (
        ((left.x - target.x) ** 2 + (left.y - target.y) ** 2)
        - ((right.x - target.x) ** 2 + (right.y - target.y) ** 2)
      ));
      position = fallback.find((candidate) => !overlaps(candidate)) ?? target;
    }

    placed.push(position);
    return {
      x: position.x,
      y: position.y,
    };
  });
}

function clampLabelPosition(position, viewport, dimensions) {
  const edgeGap = 12;
  const halfWidth = dimensions.width / 2;
  const halfHeight = dimensions.height / 2;

  return {
    x: Math.min(
      Math.max(halfWidth + edgeGap, viewport.width - halfWidth - edgeGap),
      Math.max(halfWidth + edgeGap, position.x),
    ),
    y: Math.min(
      Math.max(halfHeight + edgeGap, viewport.height - halfHeight - edgeGap),
      Math.max(halfHeight + edgeGap, position.y),
    ),
  };
}

function labelsOverlap(position, dimensions, other) {
  return (
    Math.abs(position.x - other.x)
      < (dimensions.width + other.width) / 2 + LABEL_DRAG_GAP
    && Math.abs(position.y - other.y)
      < (dimensions.height + other.height) / 2 + LABEL_DRAG_GAP
  );
}

function moveLabelWithoutOverlap(current, target, dimensions, others, viewport) {
  const boundedTarget = clampLabelPosition(target, viewport, dimensions);
  const deltaX = boundedTarget.x - current.x;
  const deltaY = boundedTarget.y - current.y;
  const steps = Math.max(1, Math.ceil(Math.hypot(deltaX, deltaY) / 4));
  let lastValid = current;

  for (let step = 1; step <= steps; step += 1) {
    const candidate = clampLabelPosition({
      x: current.x + (deltaX * step) / steps,
      y: current.y + (deltaY * step) / steps,
    }, viewport, dimensions);

    if (others.some((other) => labelsOverlap(candidate, dimensions, other))) break;
    lastValid = candidate;
  }

  return lastValid;
}

export default function GalleryPageClient({ galleries }) {
  const { t } = useI18n();
  const mapRef = useRef(null);
  const connectorsRef = useRef(null);
  const dragRef = useRef(null);
  const labelDragRef = useRef(null);
  const movedRef = useRef(false);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [labelPositions, setLabelPositions] = useState({});
  const [mapSize, setMapSize] = useState({ width: 0, height: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const [draggedLabel, setDraggedLabel] = useState(null);
  const [selectedLocationId, setSelectedLocationId] = useState(null);
  const [hoveredLocationId, setHoveredLocationId] = useState(null);

  const locationGroups = useMemo(
    () => groupGalleriesByLocation(galleries, t("gallery.unknownLocation")),
    [galleries, t],
  );

  const selectedGroup = useMemo(
    () => locationGroups.find((group) => group.id === selectedLocationId) ?? null,
    [locationGroups, selectedLocationId],
  );

  const activeLocationId = selectedLocationId ?? hoveredLocationId;
  const floatingLabels = getFloatingLabelPositions(locationGroups, pan, mapSize);
  const displayedLabels = locationGroups.map(({ id }, index) => (
    labelPositions[id] ?? floatingLabels[index]
  ));
  const mapArtSize = getMapArtSize(mapSize.height);

  useEffect(() => {
    if (!selectedGroup) return undefined;

    function handleKeyDown(event) {
      if (event.key === "Escape") {
        setSelectedLocationId(null);
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [selectedGroup]);

  useEffect(() => {
    const map = mapRef.current;
    const svg = connectorsRef.current;
    if (!map || !svg) return undefined;
    const labels = new Map(
      Array.from(map.querySelectorAll(".gallery-map-label"))
        .map((node) => [node.dataset.locationId, node]),
    );
    const pins = new Map(
      Array.from(map.querySelectorAll(".gallery-map-pin"))
        .map((node) => [node.dataset.locationId, node]),
    );
    const connections = Array.from(svg.querySelectorAll("line"))
      .map((line) => ({
        line,
        label: labels.get(line.dataset.locationId),
        pin: pins.get(line.dataset.locationId),
      }))
      .filter(({ label, pin }) => label && pin);
    let frame;

    function updateConnectors() {
      // CSS floating/hover transforms do not update React state. Measure the
      // rendered cards each frame, reading all bounds before writing SVG attrs.
      const origin = svg.getBoundingClientRect();
      const positions = connections.map(({ line, label, pin }) => {
        const card = label.getBoundingClientRect();
        const dot = pin.getBoundingClientRect();
        return {
          line,
          x1: dot.left + dot.width / 2 - origin.left,
          y1: dot.top + dot.height / 2 - origin.top,
          x2: (label.classList.contains("is-left") ? card.right : card.left) - origin.left,
          y2: card.top + card.height / 2 - origin.top,
        };
      });
      for (const { line, ...coordinates } of positions) {
        for (const [attribute, value] of Object.entries(coordinates)) {
          line.setAttribute(attribute, String(value));
        }
      }
      frame = requestAnimationFrame(updateConnectors);
    }

    frame = requestAnimationFrame(updateConnectors);
    return () => cancelAnimationFrame(frame);
  }, [locationGroups]);

  useEffect(() => {
    const node = mapRef.current;
    if (!node) return undefined;

    const updateBounds = () => {
      const { width, height } = node.getBoundingClientRect();
      setMapSize({ width, height });
      setPan((current) => clampPan(current, width, height));
    };

    updateBounds();
    const observer = new ResizeObserver(updateBounds);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  function handlePointerDown(event) {
    if (event.button !== 0) return;
    movedRef.current = false;
    if (event.target.closest("button, a")) return;
    dragRef.current = {
      pointerId: event.pointerId,
      clientX: event.clientX,
      clientY: event.clientY,
      originX: pan.x,
      originY: pan.y,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    setIsDragging(true);
  }

  function handlePointerMove(event) {
    const drag = dragRef.current;
    const node = mapRef.current;
    if (!drag || !node || drag.pointerId !== event.pointerId) return;
    const deltaX = event.clientX - drag.clientX;
    const deltaY = event.clientY - drag.clientY;
    if (Math.abs(deltaX) + Math.abs(deltaY) > 5) movedRef.current = true;
    const { width, height } = node.getBoundingClientRect();
    setPan(clampPan({
      x: drag.originX + deltaX,
      y: drag.originY + deltaY,
    }, width, height));
  }

  function endDrag(event) {
    if (dragRef.current?.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setIsDragging(false);
  }

  function handleLabelPointerDown(event, locationId) {
    if (event.button !== 0) return;
    const mapNode = mapRef.current;
    if (!mapNode) return;

    event.stopPropagation();
    movedRef.current = false;

    const mapRect = mapNode.getBoundingClientRect();
    const labelRect = event.currentTarget.getBoundingClientRect();
    const currentPosition = {
      x: labelRect.left - mapRect.left + labelRect.width / 2,
      y: labelRect.top - mapRect.top + labelRect.height / 2,
    };
    const others = Array.from(mapNode.querySelectorAll(".gallery-map-label"))
      .filter((node) => node.dataset.locationId !== locationId)
      .map((node) => {
        const rect = node.getBoundingClientRect();
        return {
          x: rect.left - mapRect.left + rect.width / 2,
          y: rect.top - mapRect.top + rect.height / 2,
          width: rect.width,
          height: rect.height,
        };
      });

    labelDragRef.current = {
      pointerId: event.pointerId,
      locationId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      clientX: event.clientX,
      clientY: event.clientY,
      currentPosition,
      dimensions: { width: labelRect.width, height: labelRect.height },
      others,
    };
    setLabelPositions((current) => ({ ...current, [locationId]: currentPosition }));
    event.currentTarget.setPointerCapture(event.pointerId);
    setDraggedLabel(locationId);
  }

  function handleLabelPointerMove(event) {
    const drag = labelDragRef.current;
    const mapNode = mapRef.current;
    if (!drag || !mapNode || drag.pointerId !== event.pointerId) return;

    event.stopPropagation();
    event.preventDefault();
    const deltaX = event.clientX - drag.clientX;
    const deltaY = event.clientY - drag.clientY;
    if (
      Math.abs(event.clientX - drag.startClientX)
        + Math.abs(event.clientY - drag.startClientY) > 5
    ) movedRef.current = true;

    const nextPosition = moveLabelWithoutOverlap(
      drag.currentPosition,
      {
        x: drag.currentPosition.x + deltaX,
        y: drag.currentPosition.y + deltaY,
      },
      drag.dimensions,
      drag.others,
      mapNode.getBoundingClientRect(),
    );

    drag.clientX = event.clientX;
    drag.clientY = event.clientY;
    drag.currentPosition = nextPosition;
    setLabelPositions((current) => ({ ...current, [drag.locationId]: nextPosition }));
  }

  function endLabelDrag(event) {
    if (labelDragRef.current?.pointerId !== event.pointerId) return;
    event.stopPropagation();
    labelDragRef.current = null;
    setDraggedLabel(null);
  }

  function handleLocationSelect(locationId) {
    if (movedRef.current) return;
    setSelectedLocationId((current) => (current === locationId ? null : locationId));
  }

  function formatMemoryCount(count) {
    return t(
      count === 1
        ? "gallery.locationMemoriesCountSingular"
        : "gallery.locationMemoriesCountPlural",
      { count },
    );
  }

  function formatItemMeta(gallery) {
    if (gallery.type === "pdf") {
      return t("gallery.photobook");
    }
    const unit = gallery.imageCount === 1
      ? t("gallery.imageSingular")
      : t("gallery.imagePlural");
    return `${gallery.imageCount} ${unit}`;
  }

  if (locationGroups.length === 0) {
    return <p className="gallery-empty">{t("gallery.empty")}</p>;
  }

  return (
    <section
      className="gallery-map-page"
      aria-label={t("gallery.locationsAriaLabel")}
    >
      <div
        ref={mapRef}
        className={`gallery-map ${isDragging ? "is-dragging" : ""} ${mapSize.width ? "is-ready" : ""}`}
        role="group"
        aria-label={t("gallery.mapAriaLabel")}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      >
        <div
          className="gallery-map-world"
          style={{
            transform: `translate3d(calc(-50% + ${pan.x}px), calc(-50% + ${pan.y}px), 0)`,
          }}
        >
          <div
            className="gallery-map-art-layer"
            style={{ width: `${mapArtSize.width}px`, height: `${mapArtSize.height}px` }}
          >
            <img
              className="gallery-map-art"
              src="/location-map.svg"
              alt=""
              aria-hidden="true"
              draggable="false"
            />

            {locationGroups.map((group) => {
              const { point } = group;
              const isActive = activeLocationId === group.id;
              return (
                <button
                  key={group.id}
                  type="button"
                  className={`gallery-map-pin ${isActive ? "is-active" : ""}`}
                  data-location-id={group.id}
                  style={{
                    left: `calc(${point.mapX}% + ${point.mapOffsetX}px)`,
                    top: `calc(${point.mapY}% + ${point.mapOffsetY}px)`,
                  }}
                  aria-label={t("gallery.openLocation", {
                    location: group.location,
                    count: group.galleries.length,
                  })}
                  onClick={() => handleLocationSelect(group.id)}
                  onMouseEnter={() => setHoveredLocationId(group.id)}
                  onMouseLeave={() => setHoveredLocationId((current) => (current === group.id ? null : current))}
                />
              );
            })}
          </div>
        </div>

        <svg ref={connectorsRef} className="gallery-map-connectors" aria-hidden="true">
          {locationGroups.map(({ id, point }, index) => {
            const labelPosition = displayedLabels[index];
            const pin = getPinWorldPosition(point, mapArtSize);
            return (
              <line
                key={id}
                data-location-id={id}
                className={activeLocationId === id ? "is-active" : ""}
                x1={(mapSize.width - MAP_WIDTH) / 2 + pan.x + pin.x}
                y1={(mapSize.height - MAP_HEIGHT) / 2 + pan.y + pin.y}
                x2={labelPosition.x}
                y2={labelPosition.y}
              />
            );
          })}
        </svg>

        {locationGroups.map((group, index) => {
          const { point } = group;
          const pin = getPinWorldPosition(point, mapArtSize);
          const pinScreenX = (mapSize.width - MAP_WIDTH) / 2 + pan.x + pin.x;
          const labelPosition = displayedLabels[index];
          const isSelected = selectedLocationId === group.id;
          return (
            <div
              key={group.id}
              className={`gallery-map-label-anchor ${draggedLabel === group.id ? "is-dragging" : ""}`}
              style={{
                left: `${labelPosition.x}px`,
                top: `${labelPosition.y}px`,
                "--gallery-label-float-x": `${6 + (index % 4) * 2}px`,
                "--gallery-label-float-y": `${4 + (index % 3) * 2}px`,
                "--gallery-label-float-duration": `${4.2 + (index % 3) * 0.65}s`,
                "--gallery-label-float-delay": `${index * -0.85}s`,
              }}
            >
              <button
                type="button"
                className={`gallery-map-label ${labelPosition.x < pinScreenX ? "is-left" : "is-right"} ${isSelected ? "is-selected" : ""}`}
                data-location-id={group.id}
                aria-expanded={isSelected}
                aria-haspopup="dialog"
                aria-label={t("gallery.openLocation", {
                  location: group.location,
                  count: group.galleries.length,
                })}
                onClick={() => handleLocationSelect(group.id)}
                onDragStart={(event) => event.preventDefault()}
                onPointerDown={(event) => handleLabelPointerDown(event, group.id)}
                onPointerMove={handleLabelPointerMove}
                onPointerUp={endLabelDrag}
                onPointerCancel={endLabelDrag}
                onMouseEnter={() => setHoveredLocationId(group.id)}
                onMouseLeave={() => setHoveredLocationId((current) => (current === group.id ? null : current))}
                onFocus={() => setHoveredLocationId(group.id)}
                onBlur={() => setHoveredLocationId((current) => (current === group.id ? null : current))}
              >
                <span className="gallery-map-label-title">{group.location}</span>
                <span className="gallery-map-label-count" aria-hidden="true">
                  {group.galleries.length}
                </span>
              </button>
            </div>
          );
        })}

        <div className="gallery-map-legend" aria-hidden="true">
          <span /> {t("gallery.dragToExplore")}
        </div>
      </div>

      {selectedGroup && (
        <div
          className="gallery-location-overlay"
          role="presentation"
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              setSelectedLocationId(null);
            }
          }}
        >
          <div
            className="gallery-location-sheet"
            role="dialog"
            aria-modal="true"
            aria-labelledby="gallery-location-sheet-title"
          >
            <div className="gallery-location-sheet-handle" aria-hidden="true" />

            <header className="gallery-location-sheet-header">
              <div className="gallery-location-sheet-heading">
                <span className="gallery-location-sheet-kicker">
                  <i className="bi bi-geo-alt-fill" aria-hidden="true" />
                  {formatMemoryCount(selectedGroup.galleries.length)}
                </span>
                <h2 id="gallery-location-sheet-title">{selectedGroup.location}</h2>
              </div>

              <button
                type="button"
                className="gallery-location-sheet-close"
                aria-label={t("gallery.closeLocationList")}
                onClick={() => setSelectedLocationId(null)}
              >
                <i className="bi bi-x-lg" aria-hidden="true" />
              </button>
            </header>

            <ul className="gallery-location-list">
              {selectedGroup.galleries.map((gallery) => (
                <li key={gallery.slug}>
                  <Link
                    href={`/gallery/${gallery.slug}`}
                    className="gallery-location-item"
                  >
                    <div className="gallery-location-item-thumb">
                      {gallery.coverSrc ? (
                        <img
                          src={gallery.coverSrc}
                          alt={gallery.coverAlt || gallery.title}
                          loading="lazy"
                        />
                      ) : (
                        <span className="gallery-location-item-thumb-fallback" aria-hidden="true">
                          <i className="bi bi-book" />
                        </span>
                      )}
                    </div>

                    <div className="gallery-location-item-body">
                      <span className="gallery-location-item-title">{gallery.title}</span>
                      {gallery.description && (
                        <p className="gallery-location-item-desc">{gallery.description}</p>
                      )}
                      <span className="gallery-location-item-meta">
                        {formatItemMeta(gallery)}
                      </span>
                    </div>

                    <span className="gallery-location-item-arrow" aria-hidden="true">
                      <i className="bi bi-arrow-right" />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </section>
  );
}

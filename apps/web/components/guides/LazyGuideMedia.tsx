"use client";

import dynamic from "next/dynamic";

// The server still emits the nav anchors and video thumbnail. Their
// interactive code lives in separate chunks from the guide's route entry.
export const GuideReadingNav = dynamic(() =>
  import("@/components/ui/SectionNav").then((module) => module.SectionNav),
);

export const GuideVideoPlayer = dynamic(() =>
  import("./YouTubeFacade").then((module) => module.YouTubeFacade),
);

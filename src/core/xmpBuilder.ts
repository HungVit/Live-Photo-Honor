import type { XmpAnalysis, XmpCompatibilityMode } from './types.ts';

function readIntAttr(xml: string, attrPattern: RegExp): number | null {
  const match = xml.match(attrPattern);
  if (!match) return null;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

export function analyzeXmpXml(xml: string | null): XmpAnalysis {
  if (!xml) {
    return {
      hasMotionPhotoFlag: false,
      hasMicroVideoFlag: false,
      itemLength: null,
      microVideoOffset: null,
      hasContainerDirectory: false,
    };
  }

  const hasMotionPhotoFlag =
    /(?:G?Camera):MotionPhoto\s*=\s*["']1["']/i.test(xml) ||
    /<(?:G?Camera):MotionPhoto>\s*1\s*<\/(?:G?Camera):MotionPhoto>/i.test(xml);

  const hasMicroVideoFlag =
    /(?:G?Camera):MicroVideo\s*=\s*["']1["']/i.test(xml) ||
    /<(?:G?Camera):MicroVideo>\s*1\s*<\/(?:G?Camera):MicroVideo>/i.test(xml);

  const hasContainerDirectory =
    /<(?:G?Container):Directory\b/i.test(xml) && /Item:Semantic\s*=\s*["']MotionPhoto["']/i.test(xml);

  // Match Item:Length on the MotionPhoto item (or GContainer:ItemLength)
  let itemLength: number | null = null;
  const motionItemMatch = xml.match(
    /<(?:G?Container:Item|rdf:Description)[^>]*Item:Semantic\s*=\s*["']MotionPhoto["'][^>]*>/i,
  );
  if (motionItemMatch) {
    itemLength = readIntAttr(motionItemMatch[0], /Item:Length\s*=\s*["'](\d+)["']/i);
  }
  if (itemLength === null) {
    itemLength = readIntAttr(xml, /(?:G?Container|Item):ItemLength\s*=\s*["'](\d+)["']/i);
  }

  const microVideoOffset = readIntAttr(
    xml,
    /(?:G?Camera):MicroVideoOffset\s*=\s*["'](\d+)["']/i,
  );

  return {
    hasMotionPhotoFlag,
    hasMicroVideoFlag,
    itemLength,
    microVideoOffset,
    hasContainerDirectory,
  };
}

function buildMotionPhotoDescription(
  mp4Length: number,
  mode: XmpCompatibilityMode,
  presentationTimestampUs: number,
): string {
  const attrs: string[] = [
    'rdf:about=""',
    'xmlns:Camera="http://ns.google.com/photos/1.0/camera/"',
  ];

  if (mode === 'dual' || mode === 'motion-photo-only') {
    attrs.push(
      'xmlns:Container="http://ns.google.com/photos/1.0/container/"',
      'xmlns:Item="http://ns.google.com/photos/1.0/container/item/"',
      'Camera:MotionPhoto="1"',
      'Camera:MotionPhotoVersion="1"',
      `Camera:MotionPhotoPresentationTimestampUs="${presentationTimestampUs}"`,
    );
  }

  if (mode === 'dual' || mode === 'microvideo-only') {
    attrs.push(
      'Camera:MicroVideo="1"',
      'Camera:MicroVideoVersion="1"',
      `Camera:MicroVideoOffset="${mp4Length}"`,
      `Camera:MicroVideoPresentationTimestampUs="${presentationTimestampUs}"`,
    );
  }

  const attrBlock = attrs.join('\n      ');

  if (mode === 'microvideo-only') {
    return `    <rdf:Description ${attrBlock}/>`;
  }

  return `    <rdf:Description ${attrBlock}>
      <Container:Directory>
        <rdf:Seq>
          <rdf:li rdf:parseType="Resource">
            <Container:Item
              Item:Mime="image/jpeg"
              Item:Semantic="Primary"
              Item:Length="0"
              Item:Padding="0"/>
          </rdf:li>
          <rdf:li rdf:parseType="Resource">
            <Container:Item
              Item:Mime="video/mp4"
              Item:Semantic="MotionPhoto"
              Item:Length="${mp4Length}"
              Item:Padding="0"/>
          </rdf:li>
        </rdf:Seq>
      </Container:Directory>
    </rdf:Description>`;
}

function stripConflictingMotionTags(rdfBody: string): string {
  let cleaned = rdfBody;
  // Remove existing Container:Directory or GContainer:Directory blocks
  cleaned = cleaned.replace(
    /<(?:G?Container):Directory\b[\s\S]*?<\/(?:G?Container):Directory>/gi,
    '',
  );
  // Remove existing MotionPhoto / MicroVideo attributes on rdf:Description
  cleaned = cleaned.replace(
    /\s+(?:G?Camera):(?:MotionPhoto|MotionPhotoVersion|MotionPhotoPresentationTimestampUs|MicroVideo|MicroVideoVersion|MicroVideoOffset|MicroVideoPresentationTimestampUs)\s*=\s*["'][^"']*["']/gi,
    '',
  );
  // Remove standalone MotionPhoto / MicroVideo elements if any
  cleaned = cleaned.replace(
    /<(?:G?Camera):(?:MotionPhoto|MotionPhotoVersion|MotionPhotoPresentationTimestampUs|MicroVideo|MicroVideoVersion|MicroVideoOffset|MicroVideoPresentationTimestampUs)\b[^>]*>[\s\S]*?<\/(?:G?Camera):[^>]+>/gi,
    '',
  );
  return cleaned;
}

const MAX_MERGED_XMP_CHARS = 50000;

/**
 * Builds a standards-compliant Adobe XMP packet with Google Motion Photo 1.0
 * (Camera:MotionPhoto + Container:Directory / Item:Length) and optional
 * legacy MicroVideo attributes.
 */
export function buildMotionPhotoXmp(
  mp4Length: number,
  options: {
    mode: XmpCompatibilityMode;
    existingXmpXml: string | null;
    preserveOriginalXmp: boolean;
    presentationTimestampUs?: number;
  },
): string {
  const pts = options.presentationTimestampUs ?? 0;
  const descriptionBlock = buildMotionPhotoDescription(mp4Length, options.mode, pts);

  if (
    options.preserveOriginalXmp &&
    options.existingXmpXml &&
    options.existingXmpXml.length < MAX_MERGED_XMP_CHARS
  ) {
    const rdfMatch = options.existingXmpXml.match(
      /(<rdf:RDF\b[^>]*>)([\s\S]*?)(<\/rdf:RDF>)/i,
    );
    if (rdfMatch) {
      const cleanedBody = stripConflictingMotionTags(rdfMatch[2]);
      const updatedRdf = `${rdfMatch[1]}${cleanedBody}\n${descriptionBlock}\n  ${rdfMatch[3]}`;
      const merged = options.existingXmpXml.replace(rdfMatch[0], updatedRdf);
      if (merged.length < MAX_MERGED_XMP_CHARS) {
        if (/<\?xpacket\b/i.test(merged)) {
          return merged;
        }
        return `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>\n${merged}\n<?xpacket end="w"?>`;
      }
    }
  }

  return `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/" x:xmptk="HONOR-to-TikTok-MotionPhoto 1.0">
  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
${descriptionBlock}
  </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;
}

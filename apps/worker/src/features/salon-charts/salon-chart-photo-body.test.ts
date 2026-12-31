import { performance } from 'node:perf_hooks';
import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  SAMPLE_BASELINE_JPEG,
  SAMPLE_LOSSLESS_WEBP,
  SAMPLE_PROGRESSIVE_JPEG,
  SAMPLE_RESTART_JPEG,
  buildExtendedWebpWithMetadata,
  buildJpegSegment,
  buildPngChunk,
  buildRgbPngWithMetadata,
  buildRichExifPayload,
  concatUint8,
  decodeJpegToRgb,
  decodeRgbPng,
  injectJpegSegmentsAfterSoi,
  inspectJpegExifSegments,
} from '../../test-utils/salon-chart-photo-fixtures.js';
import { extractSalonChartPhotoBody } from './salon-chart-photo-body.js';

describe('サロンカルテ写真の本体切り出しと付加情報整理', () => {
  it('baseline・RST・進行式JPEGの1枚目本当のEOIで後ろ（動画・MPO2枚目・70KB・3MB・EXIFサムネイルFFD9）を切り落とし、画素と向き・ICC・Adobeを保ち位置情報を消す', () => {
    const mp4MotionTrailer = new TextEncoder().encode(
      '\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom\x00\x00\x00\x20mdat_motion_video_with_\xff\xd9_inside',
    );
    const xmpMotion = buildJpegSegment(
      0xe1,
      new TextEncoder().encode('http://ns.adobe.com/xap/1.0/\0<rdf:RDF GCamera:MicroVideo="1" GPS="35.6580,139.7016"/>'),
    );
    const mpfSegment = buildJpegSegment(
      0xe2,
      concatUint8(new TextEncoder().encode('MPF\0'), new Uint8Array(32).fill(0x02)),
    );
    const iccChunk1 = buildJpegSegment(
      0xe2,
      concatUint8(new TextEncoder().encode('ICC_PROFILE\0'), Uint8Array.of(1, 2), new Uint8Array(40_000).fill(0x43)),
    );
    const iccChunk2 = buildJpegSegment(
      0xe2,
      concatUint8(new TextEncoder().encode('ICC_PROFILE\0'), Uint8Array.of(2, 2), new Uint8Array(35_000).fill(0x44)),
    );
    const adobeApp14 = buildJpegSegment(
      0xee,
      Uint8Array.from([0x41, 0x64, 0x6f, 0x62, 0x65, 0x00, 0x64, 0x00, 0x00, 0x00, 0x00, 0x01]),
    );
    const commentSeg = buildJpegSegment(0xfe, new TextEncoder().encode('Customer_Address_MinatoKu_Tokyo'));
    const iptcApp13 = buildJpegSegment(0xed, new TextEncoder().encode('Photoshop 3.0\0SecretGPS'));
    const jfifWithThumb = buildJpegSegment(
      0xe0,
      concatUint8(
        Uint8Array.from([0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x02, 0x01, 0x00, 0x48, 0x00, 0x48, 0x02, 0x02]),
        new Uint8Array(12).fill(0xaa),
      ),
    );

    const largeExifLe6 = buildJpegSegment(
      0xe1,
      buildRichExifPayload({
        orientation: 6,
        littleEndian: true,
        includeThumbnailWithEoi: true,
        extraPaddingBytes: 42_000,
      }),
    );
    const baseCoreRich = concatUint8(
      Uint8Array.of(0xff, 0xd8),
      jfifWithThumb,
      largeExifLe6,
      xmpMotion,
      iccChunk1,
      iccChunk2,
      adobeApp14,
      iptcApp13,
      commentSeg,
      SAMPLE_BASELINE_JPEG.subarray(20),
    );

    const expectedPixelsBase = decodeJpegToRgb(SAMPLE_BASELINE_JPEG);
    const trailer70k = new Uint8Array(70_000).fill(0x7a);
    const trailer3Mb = new Uint8Array(3 * 1024 * 1024);
    trailer3Mb.fill(0x55);
    trailer3Mb[1_500_000] = 0xff;
    trailer3Mb[1_500_001] = 0xd9;

    const outFromMotion = extractSalonChartPhotoBody(concatUint8(baseCoreRich, mp4MotionTrailer), 'image/jpeg')!;
    const outFrom70k = extractSalonChartPhotoBody(concatUint8(baseCoreRich, trailer70k), 'image/jpeg')!;
    const outFrom3Mb = extractSalonChartPhotoBody(concatUint8(baseCoreRich, trailer3Mb), 'image/jpeg')!;

    expect(outFromMotion).not.toBeNull();
    expect(Buffer.compare(outFromMotion, outFrom70k)).toBe(0);
    expect(Buffer.compare(outFromMotion, outFrom3Mb)).toBe(0);
    expect(outFromMotion[outFromMotion.byteLength - 2]).toBe(0xff);
    expect(outFromMotion[outFromMotion.byteLength - 1]).toBe(0xd9);

    expect(decodeJpegToRgb(outFromMotion)).toEqual(expectedPixelsBase);

    expect(inspectJpegExifSegments(outFromMotion)).toEqual({
      exifCount: 1,
      orientation: 6,
      exifSegmentLengths: [36],
    });
    const outText = new TextDecoder('latin1').decode(outFromMotion);
    expect(outText).toContain('ICC_PROFILE');
    expect(outText).toContain('Adobe');
    for (const forbidden of ['SecretCameraMaker', '35.6580', '2026:12:30', 'MicroVideo', 'MinatoKu', 'Photoshop', 'ftypmp42']) {
      expect(outText).not.toContain(forbidden);
    }

    const secondFrameJpeg = SAMPLE_RESTART_JPEG;
    const mpoTwoFrames = concatUint8(
      injectJpegSegmentsAfterSoi(SAMPLE_BASELINE_JPEG, [mpfSegment]),
      secondFrameJpeg,
    );
    const outMpo = extractSalonChartPhotoBody(mpoTwoFrames, 'image/jpeg')!;
    expect(outMpo).not.toBeNull();
    expect(new TextDecoder('latin1').decode(outMpo)).not.toContain('MPF\0');
    expect(decodeJpegToRgb(outMpo)).toEqual(expectedPixelsBase);
    expect(outMpo.byteLength).toBeLessThan(mpoTwoFrames.byteLength - secondFrameJpeg.byteLength + 4);

    const exifBe8 = buildJpegSegment(
      0xe1,
      buildRichExifPayload({ orientation: 8, littleEndian: false, includeThumbnailWithEoi: true }),
    );
    const progWithExifAndVideo = concatUint8(
      injectJpegSegmentsAfterSoi(SAMPLE_PROGRESSIVE_JPEG, [exifBe8, commentSeg]),
      mp4MotionTrailer,
    );
    const outProg = extractSalonChartPhotoBody(progWithExifAndVideo, 'image/jpeg')!;
    expect(outProg).not.toBeNull();
    expect(inspectJpegExifSegments(outProg)).toEqual({
      exifCount: 1,
      orientation: 8,
      exifSegmentLengths: [36],
    });
    expect(decodeJpegToRgb(outProg)).toEqual(decodeJpegToRgb(SAMPLE_PROGRESSIVE_JPEG));

    const outRst = extractSalonChartPhotoBody(concatUint8(SAMPLE_RESTART_JPEG, mp4MotionTrailer), 'image/jpeg')!;
    expect(decodeJpegToRgb(outRst)).toEqual(decodeJpegToRgb(SAMPLE_RESTART_JPEG));

    const exifOri1 = buildJpegSegment(
      0xe1,
      buildRichExifPayload({ orientation: 1, littleEndian: true, includeThumbnailWithEoi: true }),
    );
    const outOri1 = extractSalonChartPhotoBody(
      injectJpegSegmentsAfterSoi(SAMPLE_BASELINE_JPEG, [exifOri1]),
      'image/jpeg',
    )!;
    expect(inspectJpegExifSegments(outOri1)).toEqual({
      exifCount: 0,
      orientation: null,
      exifSegmentLengths: [],
    });
    expect(new TextDecoder('latin1').decode(outOri1)).not.toContain('Exif');
  });

  it('PNGとWebPの終端より後ろを切り落とし、撮影場所メタデータを除去してVP8X旗とRIFF長を整合させ画素を保つ', () => {
    const exifChunk = buildPngChunk('eXIf', buildRichExifPayload({ orientation: 6 }).subarray(6));
    const textChunk = buildPngChunk('tEXt', new TextEncoder().encode('GPS\0Tokyo_35.6812_139.7671'));
    const ztxtChunk = buildPngChunk('zTXt', concatUint8(new TextEncoder().encode('Comment\0\0'), new Uint8Array(deflateSync(Buffer.from('ShibuyaSecret')))));
    const itxtChunk = buildPngChunk('iTXt', new TextEncoder().encode('Location\0\0\0\0\0渋谷区表参道'));
    const timeChunk = buildPngChunk('tIME', Uint8Array.from([0x07, 0xea, 12, 30, 10, 20, 30]));
    const { png, pixels } = buildRgbPngWithMetadata(12, 10, [
      exifChunk,
      textChunk,
      ztxtChunk,
      itxtChunk,
      timeChunk,
    ]);
    const pngWithTrailer = concatUint8(png, new Uint8Array(70_000).fill(0x99));
    const cleanedPng = extractSalonChartPhotoBody(pngWithTrailer, 'image/png')!;
    expect(cleanedPng).not.toBeNull();
    expect(
      Array.from(cleanedPng.subarray(cleanedPng.byteLength - 12)),
    ).toEqual([0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
    expect(decodeRgbPng(cleanedPng)).toEqual({ width: 12, height: 10, pixels });
    const pngStr = new TextDecoder('latin1').decode(cleanedPng);
    for (const chunkOrSecret of ['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME', '35.6812']) {
      expect(pngStr).not.toContain(chunkOrSecret);
    }
    expect(new TextDecoder().decode(cleanedPng)).not.toContain('渋谷区');

    const iccBytes = new TextEncoder().encode('WEBP_DISPLAY_P3_ICC_PROFILE_PAYLOAD');
    const webp = buildExtendedWebpWithMetadata({
      iccBytes,
      exifBytes: buildRichExifPayload({ orientation: 3 }),
      xmpBytes: new TextEncoder().encode('<x:xmpmeta>GPS:35.6812,139.7671</x:xmpmeta>'),
    });
    expect(webp[20]).toBe(0x3c);
    const webpWithTrailer = concatUint8(webp, new TextEncoder().encode('TRAILING_VIDEO_FTYPMP42'));
    const cleanedWebp = extractSalonChartPhotoBody(webpWithTrailer, 'image/webp')!;
    expect(cleanedWebp).not.toBeNull();

    const riffSize = (
      cleanedWebp[4]!
      | (cleanedWebp[5]! << 8)
      | (cleanedWebp[6]! << 16)
      | (cleanedWebp[7]! << 24)
    ) >>> 0;
    expect(riffSize).toBe(cleanedWebp.byteLength - 8);
    expect(cleanedWebp[20]).toBe(0x30);

    const webpStr = new TextDecoder('latin1').decode(cleanedWebp);
    expect(webpStr).toContain('WEBP_DISPLAY_P3_ICC_PROFILE_PAYLOAD');
    expect(webpStr).not.toContain('35.6812');
    expect(webpStr).not.toContain('xmpmeta');
    expect(webpStr).not.toContain('TRAILING_VIDEO');
    const origVp8l = SAMPLE_LOSSLESS_WEBP.subarray(12);
    expect(Buffer.from(cleanedWebp).includes(Buffer.from(origVp8l))).toBe(true);
  });

  it('途中で切れた画像・区切りの長さが嘘の画像・本体が無い画像はすべてnullを返し、10MB入力でも1回の線形走査で完了する', () => {
    expect(extractSalonChartPhotoBody(SAMPLE_BASELINE_JPEG.subarray(0, SAMPLE_BASELINE_JPEG.byteLength - 2), 'image/jpeg')).toBeNull();
    expect(extractSalonChartPhotoBody(SAMPLE_BASELINE_JPEG.subarray(0, SAMPLE_BASELINE_JPEG.byteLength - 15), 'image/jpeg')).toBeNull();
    expect(extractSalonChartPhotoBody(Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]), 'image/jpeg')).toBeNull();
    expect(extractSalonChartPhotoBody(Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x00, 0xff, 0xd9]), 'image/jpeg')).toBeNull();
    expect(extractSalonChartPhotoBody(Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff, 0x45, 0x78, 0xff, 0xd9]), 'image/jpeg')).toBeNull();

    const { png } = buildRgbPngWithMetadata(4, 4);
    expect(extractSalonChartPhotoBody(png.subarray(0, png.byteLength - 4), 'image/png')).toBeNull();
    const liedPng = png.slice();
    liedPng[33] = 0x7f;
    liedPng[34] = 0xff;
    liedPng[35] = 0xff;
    liedPng[36] = 0xff;
    expect(extractSalonChartPhotoBody(liedPng, 'image/png')).toBeNull();
    const noIdatPng = concatUint8(
      Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      png.subarray(8, 33),
      buildPngChunk('IEND', new Uint8Array(0)),
    );
    expect(extractSalonChartPhotoBody(noIdatPng, 'image/png')).toBeNull();

    expect(extractSalonChartPhotoBody(SAMPLE_LOSSLESS_WEBP.subarray(0, SAMPLE_LOSSLESS_WEBP.byteLength - 6), 'image/webp')).toBeNull();
    const liedWebpChunk = SAMPLE_LOSSLESS_WEBP.slice();
    liedWebpChunk[16] = 0xff;
    liedWebpChunk[17] = 0xff;
    expect(extractSalonChartPhotoBody(liedWebpChunk, 'image/webp')).toBeNull();
    const vp8xOnlyWebp = Uint8Array.from([
      0x52, 0x49, 0x46, 0x46, 22, 0, 0, 0, 0x57, 0x45, 0x42, 0x50,
      0x56, 0x50, 0x38, 0x58, 10, 0, 0, 0, 0, 0, 0, 0, 7, 0, 0, 7, 0, 0,
    ]);
    expect(extractSalonChartPhotoBody(vp8xOnlyWebp, 'image/webp')).toBeNull();

    const maxBytes = 10_485_760;
    const stuffed10Mb = new Uint8Array(maxBytes);
    const prefix = SAMPLE_BASELINE_JPEG.subarray(0, SAMPLE_BASELINE_JPEG.byteLength - 2);
    stuffed10Mb.set(prefix, 0);
    let fillPos = prefix.byteLength;
    if ((maxBytes - 2 - fillPos) % 2 === 1) {
      stuffed10Mb[fillPos] = 0x20;
      fillPos += 1;
    }
    for (let i = fillPos; i < maxBytes - 2; i += 2) {
      stuffed10Mb[i] = 0xff;
      stuffed10Mb[i + 1] = 0x00;
    }
    stuffed10Mb[maxBytes - 2] = 0xff;
    stuffed10Mb[maxBytes - 1] = 0xd9;

    const startMs = performance.now();
    const parsed10Mb = extractSalonChartPhotoBody(stuffed10Mb, 'image/jpeg');
    const elapsedMs = performance.now() - startMs;
    expect(parsed10Mb?.byteLength).toBe(maxBytes);
    expect(elapsedMs).toBeLessThan(500);
  });
});

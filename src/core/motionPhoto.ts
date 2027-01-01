// ColorOS compatibility experiment: EXIF UserComment in a minimal TIFF.
function colorOsExif(variant: string) {
  const comment = new Uint8Array(variant==='A' ? 21 : 256)
  comment.set(new TextEncoder().encode(variant==='A' ? 'ASCII\0\0\0Oplus_8388608' : 'oplus_11534368'))
  const bytes = new Uint8Array(10 + 44 + comment.length)
  bytes.set([0xff,0xe1,(bytes.length-2)>>8,bytes.length-2,69,120,105,102,0,0])
  const tiff = new DataView(bytes.buffer,10)
  tiff.setUint16(0,0x4d4d)
  tiff.setUint16(2,42)
  tiff.setUint32(4,8)
  // IFD0 points to the Exif IFD, which contains one UNDEFINED tag.
  tiff.setUint16(8,1)
  tiff.setUint16(10,0x8769)
  tiff.setUint16(12,4)
  tiff.setUint32(14,1)
  tiff.setUint32(18,26)
  tiff.setUint16(26,1)
  tiff.setUint16(28,0x9286)
  tiff.setUint16(30,7)
  tiff.setUint32(32,comment.length)
  tiff.setUint32(36,44)
  bytes.set(comment,54)
  return bytes
}

// One primary JPEG, no HDR gain map. MP offsets are relative to the TIFF header.
function primaryIndex(size: number) {
  const bytes=new Uint8Array(74)
  bytes.set([255,226,0,72,77,80,70,0,77,77,0,42,0,0,0,8,0,3])
  const view=new DataView(bytes.buffer,8)
  function entry(pos: number,tag: number,type: number,count: number,value: number){
    view.setUint16(pos,tag)
    view.setUint16(pos+2,type)
    view.setUint32(pos+4,count)
    view.setUint32(pos+8,value)
  }
  entry(10,0xb000,7,4,0x30313030)
  entry(22,0xb001,4,1,1)
  entry(34,0xb002,7,16,50)
  // Baseline MP Primary, matching the first entry in the Find X8 sample.
  view.setUint32(50,0x00030000)
  view.setUint32(54,size+bytes.length)
  return bytes
}

export function motionPhoto(jpeg: Blob, mp4: ArrayBuffer, variant: 'A'|'B'|'C', timestampUs = 1600000) {
  // The lab uses the start of loop three. The editor supplies the actual frame time.
  const timestamp=variant==='B' ? timestampUs : 0
  const extra=variant==='C'
    ? `GCamera:MicroVideo="1" GCamera:MicroVideoVersion="1" GCamera:MicroVideoOffset="${mp4.byteLength}" GCamera:MicroVideoPresentationTimestampUs="0"`
    : ''
  // Android Motion Photo 1.0: JPEG APP1 XMP directory, then MP4 at EOF.
  const packet = new TextEncoder().encode(`http://ns.adobe.com/xap/1.0/\0<x:xmpmeta xmlns:x="adobe:ns:meta/">
    <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
      <rdf:Description rdf:about="" xmlns:GCamera="http://ns.google.com/photos/1.0/camera/"
        xmlns:OpCamera="http://ns.oplus.com/photos/1.0/camera/"
        xmlns:Container="http://ns.google.com/photos/1.0/container/"
        xmlns:Item="http://ns.google.com/photos/1.0/container/item/"
        GCamera:MotionPhoto="1" GCamera:MotionPhotoVersion="1" GCamera:MotionPhotoPresentationTimestampUs="${timestamp}"
        OpCamera:MotionPhotoOwner="oplus" OpCamera:OLivePhotoVersion="2" OpCamera:VideoLength="${mp4.byteLength}"
        OpCamera:MotionPhotoPrimaryPresentationTimestampUs="${timestamp}"
        ${variant==='A' ? 'OpCamera:MotionPhotoFeatureFlag="1"' : extra}>
        <Container:Directory><rdf:Seq>
          <rdf:li rdf:parseType="Resource"><Container:Item Item:Mime="image/jpeg" Item:Semantic="Primary" Item:Length="0" Item:Padding="0"/></rdf:li>
          <rdf:li rdf:parseType="Resource"><Container:Item Item:Mime="video/mp4" Item:Semantic="MotionPhoto" Item:Length="${mp4.byteLength}"/></rdf:li>
        </rdf:Seq></Container:Directory>
      </rdf:Description>
    </rdf:RDF></x:xmpmeta>`)
  const size = packet.length + 2
  const header = new Uint8Array([255,225,size >> 8,size & 255])
  const exif=colorOsExif(variant)
  const index=primaryIndex(jpeg.size+exif.length+header.length+packet.length)
  return new Blob([jpeg.slice(0,2),exif,header,packet,index,jpeg.slice(2),mp4],{type:'image/jpeg'})
}

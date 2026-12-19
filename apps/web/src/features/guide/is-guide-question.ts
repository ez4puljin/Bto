export const isGuideQuestion = (text: string) =>
  /(?:^|[\s,])(яаж|яaж|хэрхэн|хаанаас|хаана|заавар|тайлбарла|яагаад болохгүй|yaj|yaaj|herhen|haanaas|haana|zaavar|tailbarla)(?=$|[\s.,?!])/iu.test(
    text,
  );

// Source pages for the stock illustrations. Sizes refer to the JPEG variant below.
const photos = {
  team: ['photo-1617817546276-80b86dd60151', 83858], // https://unsplash.com/photos/tnVdQGmWtb0
  notes: ['photo-1726726192155-fefdf941459a', 96990], // https://unsplash.com/photos/-vEt5QioBcM
  pencils: ['photo-1764044371605-2cca53780645', 103773], // https://unsplash.com/photos/qTTj5u_ZoAo
  school: ['photo-1542216172-f356fdd22653', 88191], // https://unsplash.com/photos/9-kKRL6aiik
  clothes: ['photo-1777394615575-ec1da2f97c31', 187247], // https://unsplash.com/photos/eM1t2kX2Dz4
  sweaters: ['photo-1760013531865-89ff324f83a6', 349367], // https://unsplash.com/photos/05O5v_aBkO0
  kit: ['photo-1600091474842-83bb9c05a723', 100377], // https://unsplash.com/photos/ZyxNWi3JCto
  bandage: ['photo-1765996796562-ce301df337a0', 100922], // https://unsplash.com/photos/nGfxoclUgSI
  cooler: ['photo-1731342484101-c91e0cc1971f', 52498], // https://unsplash.com/photos/cyD7Xl4kSRM
  water: ['photo-1721622248657-55b1c5ec1dbe', 302885], // https://unsplash.com/photos/_vaAZ86LBXk
  bottles: ['photo-1715065589920-6f3ba3f071c6', 250421], // https://unsplash.com/photos/I0D2Mt3nGEY
  kitchen: ['photo-1641440615059-42c8ed3af8c8', 328137], // https://unsplash.com/photos/nOG5RGMmEKk
  lunch: ['photo-1684655531429-09beccf4adde', 176826], // https://unsplash.com/photos/m-_ROuU7L9s
  meal: ['photo-1787813583468-798079ccbb02', 109629], // https://unsplash.com/photos/qXbhi37xgoc
  terraces: ['photo-1790577845164-b3229720a01e', 312286], // https://unsplash.com/photos/LJcHSsGTPhk
  rescue: ['photo-1741081288260-877057e3fa27', 172863], // https://unsplash.com/photos/_hlDpQwfQnY
  valley: ['photo-1771783972615-8892ff01889d', 141909], // https://unsplash.com/photos/bpPFy_zo0jM
  river: ['photo-1786803509994-33e09e2b0654', 261682], // https://unsplash.com/photos/mKqdOWUJ5xI
  camp: ['photo-1704356408902-e6d06e0d8971', 306760], // https://unsplash.com/photos/TLfeHP2SYdo
  tent: ['photo-1525175867161-0cc43380b602', 196847], // https://unsplash.com/photos/qJH88RrZsR0
  cartons: ['photo-1792490681728-b65dc6f10ea1', 112019], // https://unsplash.com/photos/HU6HVMsr4N4
  packing: ['photo-1769355104335-acef3aa4c9b6', 72443], // https://unsplash.com/photos/RVP3wAw9gJY
  loading: ['photo-1794230751709-bec47921710d', 259942], // https://unsplash.com/photos/tuT0h09OBw8
  van: ['photo-1580674285054-bed31e145f59', 148886], // https://unsplash.com/photos/q8kR_ie6WnI
  stock: ['photo-1720788613534-fbfce4cf7495', 162141], // https://unsplash.com/photos/fiq7BrQl8nE
  warehouse: ['photo-1773125929765-99d4d67e831d', 374010], // https://unsplash.com/photos/RI_VrbUngcA
  rice: ['photo-1586201375761-83865001e31c', 203980], // https://unsplash.com/photos/-LdilhDx3sk
  bowl: ['photo-1704916029542-da6fa7bc34e7', 36818], // https://unsplash.com/photos/fO_YTKB-eh8
  sacks: ['photo-1790438716406-0bf98fdab808', 209178], // https://unsplash.com/photos/NV7JE-epsPg
  library: ['photo-1776278705079-b2090290994e', 83852], // https://unsplash.com/photos/U3NvR6JJuiw
  books: ['photo-1693917000983-3b48d0deff74', 86873], // https://unsplash.com/photos/g7kFGOV7VI0
  reading: ['photo-1702024145550-8e13d8861b72', 116439], // https://unsplash.com/photos/bgt3VPnbYBU
  mask: ['photo-1582883040775-f98dd8c04597', 99883], // https://unsplash.com/photos/Zh-btVpBcdw
};

export function photo(key) {
  const [id, sizeBytes] = photos[key];
  return {
    imageUrl: `https://images.unsplash.com/${id}?w=1080&fit=crop&fm=jpg&q=78`,
    mimeType: 'image/jpeg',
    sizeBytes,
  };
}

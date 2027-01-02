'use client';

import { goodsLiveErrorText, type GoodsLiveAnswer, type GoodsLiveName } from '../../../lib/goods-and-live';
import { useWriteAt } from '../change-requests/use-write';

const GOODS_AND_LIVE = (name: GoodsLiveName) => ({ url: '/bff/goods-and-live', also: { name } });

/** One form about goods, a livestream or the settings of the shop. `id` is '' for a write that makes something new. */
export const useGoodsWrite = (name: GoodsLiveName, id = '') => useWriteAt<GoodsLiveName, GoodsLiveAnswer>(GOODS_AND_LIVE, name, id, goodsLiveErrorText);

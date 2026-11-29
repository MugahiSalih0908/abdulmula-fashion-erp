// src/context/ScrollContainerContext.js
// Gives pages a stable ref to the app shell's scroll container (#main-content),
// for measuring headers, scrolling to sections and collapsing app bars.
import { createContext, useContext } from 'react';

export const ScrollContainerContext = createContext({ current: null });

export const useScrollContainer = () => useContext(ScrollContainerContext);

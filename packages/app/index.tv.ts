// Keep the TV release independent of Expo Router's phone route graph.
import { polyfillCrypto } from "./src/polyfills/crypto";
polyfillCrypto();
import "./src/styles/unistyles";
import { registerRootComponent } from "expo";
import { TVApp } from "./src/tv/app";

registerRootComponent(TVApp);

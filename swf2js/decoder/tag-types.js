/**
 * @fileoverview SWF tag type codes and JSDoc typedefs for all known tag shapes.
 * Tag codes from the SWF-19 specification.
 */

// --- Tag type code constants ---

export const TAG = {
  End:                    0,
  ShowFrame:              1,
  DefineShape:            2,
  PlaceObject:            4,
  RemoveObject:           5,
  DefineBits:             6,
  DefineButton:           7,
  JPEGTables:             8,
  SetBackgroundColor:     9,
  DefineFont:             10,
  DefineText:             11,
  DoAction:               12,
  DefineFontInfo:         13,
  DefineSound:            14,
  StartSound:             15,
  DefineButtonSound:      17,
  SoundStreamHead:        18,
  SoundStreamBlock:       19,
  DefineBitsLossless:     20,
  DefineBitsJPEG2:        21,
  DefineShape2:           22,
  DefineButtonCxform:     23,
  Protect:                24,
  PlaceObject2:           26,
  RemoveObject2:          28,
  DefineShape3:           32,
  DefineText2:            33,
  DefineButton2:          34,
  DefineBitsJPEG3:        35,
  DefineBitsLossless2:    36,
  DefineEditText:         37,
  DefineSprite:           39,
  FrameLabel:             43,
  SoundStreamHead2:       45,
  DefineMorphShape:       46,
  DefineFont2:            48,
  ExportAssets:           56,
  ImportAssets:           57,
  DoInitAction:           59,
  DefineVideoStream:      60,
  VideoFrame:             61,
  DefineFontInfo2:        62,
  EnableDebugger2:        64,
  ScriptLimits:           65,
  SetTabIndex:            66,
  FileAttributes:         69,
  PlaceObject3:           70,
  ImportAssets2:          71,
  DoABCDefine:            72,
  DefineFontAlignZones:   73,
  CSMTextSettings:        74,
  DefineFont3:            75,
  SymbolClass:            76,
  Metadata:               77,
  DefineScalingGrid:      78,
  DoABC:                  82,
  DefineShape4:           83,
  DefineMorphShape2:      84,
  DefineSceneAndFrameLabelData: 86,
  DefineBinaryData:       87,
  DefineFontName:         88,
  StartSound2:            89,
  DefineBitsJPEG4:        90,
  DefineFont4:            91,
  EnableTelemetry:        93,
};

// --- JSDoc typedefs for decoded tag shapes ---

/**
 * @typedef {Object} ShowFrameTag
 * @property {"ShowFrame"} type
 */

/**
 * @typedef {Object} SetBackgroundColorTag
 * @property {"SetBackgroundColor"} type
 * @property {{ r: number, g: number, b: number }} color
 */

/**
 * @typedef {Object} FrameLabelTag
 * @property {"FrameLabel"} type
 * @property {string} name
 */

/**
 * @typedef {Object} PlaceObjectTag
 * @property {"PlaceObject"|"PlaceObject2"|"PlaceObject3"} type
 * @property {number} depth
 * @property {number} [characterId]
 * @property {import('../model/swf-document.js').Matrix} [matrix]
 * @property {import('../model/swf-document.js').ColorTransform} [colorTransform]
 * @property {string} [name]
 * @property {boolean} move  - true = modify mode (no characterId instantiation)
 */

/**
 * @typedef {Object} RemoveObjectTag
 * @property {"RemoveObject"|"RemoveObject2"} type
 * @property {number} depth
 * @property {number} [characterId]
 */

/**
 * @typedef {Object} DoActionTag
 * @property {"DoAction"} type
 * @property {Uint8Array} bytecode
 */

/**
 * @typedef {Object} DoInitActionTag
 * @property {"DoInitAction"} type
 * @property {number} spriteId
 * @property {Uint8Array} bytecode
 */

/**
 * @typedef {Object} DoABCTag
 * @property {"DoABC"} type
 * @property {number} flags
 * @property {string} name
 * @property {Uint8Array} abcData
 */

/**
 * @typedef {Object} FileAttributesTag
 * @property {"FileAttributes"} type
 * @property {number} flags
 */

/**
 * @typedef {Object} MetadataTag
 * @property {"Metadata"} type
 * @property {string} xml
 */

/**
 * @typedef {Object} EndTag
 * @property {"End"} type
 */

/**
 * @typedef {Object} UnknownTag
 * @property {"Unknown"} type
 * @property {number} code
 * @property {Uint8Array} data
 */

// --- Character tag typedefs ---

/**
 * @typedef {Object} ShapeCharacter
 * @property {"Shape"} type
 * @property {number} characterId
 * @property {1|2|3|4} version
 * @property {import('../model/swf-document.js').Rect} bounds
 * @property {Uint8Array} rawData  - raw tag bytes for later shape record parsing
 */

/**
 * @typedef {Object} MorphShapeCharacter
 * @property {"MorphShape"} type
 * @property {number} characterId
 * @property {1|2} version
 * @property {Uint8Array} rawData
 */

/**
 * @typedef {Object} BitmapCharacter
 * @property {"Bitmap"} type
 * @property {number} characterId
 * @property {"lossless1"|"lossless2"|"jpeg1"|"jpeg2"|"jpeg3"|"jpeg4"} format
 * @property {number} [width]
 * @property {number} [height]
 * @property {Uint8Array} rawData - JPEG bytes (jpeg*) or RGBA pixels (lossless*)
 * @property {Uint8Array} [alphaData] - zlib-compressed alpha for jpeg3/jpeg4
 * @property {number} [deblockParam] - jpeg4 deblocking parameter
 */

/**
 * @typedef {Object} SoundCharacter
 * @property {"Sound"} type
 * @property {number} characterId
 * @property {number} codecId   - 0=PCM, 1=ADPCM, 2=MP3, 6=Nellymoser, 11=Speex
 * @property {number} sampleRate
 * @property {boolean} is16bit
 * @property {boolean} isStereo
 * @property {number} sampleCount
 * @property {Uint8Array} rawData
 */

/**
 * @typedef {Object} SpriteCharacter
 * @property {"Sprite"} type
 * @property {number} characterId
 * @property {number} frameCount
 * @property {import('../model/swf-document.js').RawTag[]} tags
 */

/**
 * @typedef {Object} FontCharacter
 * @property {"Font"} type
 * @property {number} characterId
 * @property {1|2|3|4} version
 * @property {string} [name]
 * @property {Uint8Array} rawData
 */

/**
 * @typedef {Object} TextCharacter
 * @property {"Text"} type
 * @property {number} characterId
 * @property {1|2} version
 * @property {Uint8Array} rawData
 */

/**
 * @typedef {Object} EditTextCharacter
 * @property {"EditText"} type
 * @property {number} characterId
 * @property {import('../model/swf-document.js').Rect} bounds
 * @property {string} [variableName]
 * @property {string} [initialText]
 * @property {boolean} readOnly
 * @property {Uint8Array} rawData
 */

/**
 * @typedef {Object} ButtonCharacter
 * @property {"Button"} type
 * @property {number} characterId
 * @property {1|2} version
 * @property {Uint8Array} rawData
 */

/**
 * @typedef {Object} VideoStreamCharacter
 * @property {"VideoStream"} type
 * @property {number} characterId
 * @property {number} frameCount
 * @property {number} width
 * @property {number} height
 * @property {number} codec
 */

/**
 * @typedef {ShapeCharacter|MorphShapeCharacter|BitmapCharacter|SoundCharacter|SpriteCharacter|FontCharacter|TextCharacter|EditTextCharacter|ButtonCharacter|VideoStreamCharacter} DecodedCharacter
 */

export {};

// The four SOUNDINFO slots in DefineButtonSound use this fixed file order.
export const BUTTON_SOUND_TRANSITIONS = ['overUpToIdle', 'idleToOverUp', 'overUpToOverDown', 'overDownToOverUp'];

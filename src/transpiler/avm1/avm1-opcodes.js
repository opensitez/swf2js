/**
 * @fileoverview AVM1 opcode constants and metadata.
 * Opcodes < 0x80 have no payload. Opcodes >= 0x80 are followed by a UI16 length + data.
 */

/** @enum {number} */
export const OP = {
  // Reserved in the SWF action table. Boxhead 2 has branches that land on this
  // byte inside an ActionPush length field, where it is then decoded as an action.
  Reserved03:     0x03,
  // Stack / arithmetic
  Add:            0x0A,
  Add2:           0x47,
  Subtract:       0x0B,
  Multiply:       0x0C,
  Divide:         0x0D,
  Modulo:         0x3F,
  Increment:      0x50,
  Decrement:      0x51,
  ToInteger:      0x18,
  StoreRegister:  0x87,
  Extends:        0x69,
  CallFrame:      0x9E,
  Equals:         0x0E,
  Equals2:        0x49,
  LessThan:       0x0F,
  LessThan2:      0x48,
  Greater:        0x67,
  StrictEquals:   0x66,
  StringAdd:      0x21,
  StringEquals:   0x13,
  StringLessThan: 0x29,
  StringGreater:  0x68,
  StringLength:   0x14,
  StringExtract:  0x15,
  StringCompare:  0x29,

  // Logic
  And:            0x10,
  Or:             0x11,
  Not:            0x12,
  BitAnd:         0x60,
  BitOr:          0x61,
  BitXor:         0x62,
  BitLShift:      0x63,
  BitRShift:      0x64,
  BitURShift:     0x65,
  LogicalAnd:     0x10,
  LogicalOr:      0x11,

  // Stack manipulation
  Pop:            0x17,
  Dup:            0x4C,
  Swap:           0x4D,
  PushDuplicate:  0x4C,

  // Variables
  GetVariable:    0x1C,
  SetVariable:    0x1D,
  DefineLocal:    0x3C,
  DefineLocal2:   0x41,
  Delete:         0x3A,
  Delete2:        0x3B,
  Enumerate:      0x46,
  Enumerate2:     0x55,

  // Members / properties
  GetMember:      0x4E,
  SetMember:      0x4F,
  GetProperty:    0x22,
  SetProperty:    0x23,
  GetNamedMember: 0x4E,

  // Object
  NewObject:      0x40,
  NewMethod:      0x53,
  InitArray:      0x42,
  InitObject:     0x43,
  TypeOf:         0x44,
  TargetPath:     0x45,
  InstanceOf:     0x54,
  Cast:           0x2B,
  Implements:     0x2C,

  // Functions
  CallFunction:   0x3D,
  CallMethod:     0x52,
  Return:         0x3E,
  DefineFunction: 0x9B,  // >= 0x80: has length
  DefineFunction2:0x8E,

  // Control flow
  Jump:           0x99,
  If:             0x9D,
  With:           0x94,
  Try:            0x8F,
  Throw:          0x2A,
  End:            0x00,

  // Timeline
  GotoFrame:      0x81,
  GotoFrame2:     0x9F,
  GotoLabel:      0x8C,
  Play:           0x06,
  Stop:           0x07,
  StopSounds:     0x09,
  NextFrame:      0x04,
  PrevFrame:      0x05,
  ToggleQuality:  0x08,

  // URL / loader
  GetURL:         0x83,
  GetURL2:        0x9A,
  LoadMovie:      0x9A,
  UnloadMovie:    0x44,

  // Push / constant pool
  Push:           0x96,
  ConstantPool:   0x88,

  // Misc
  Trace:          0x26,
  RandomNumber:   0x30,
  GetTime:        0x34,
  FSCommand2:     0x2D,
  SetTarget:      0x8B,
  SetTarget2:     0x20,
  ToNumber:       0x4A,
  ToString:       0x4B,
  TypeOf2:        0x44,
  Chr:            0x33,
  Ord:            0x32,
  MBAsciiToChar:  0x37,
  MBCharToAscii:  0x36,
  MBStringExtract:0x35,
  MBStringLength: 0x31,
  CloneSprite:    0x24,
  RemoveSprite:   0x25,
  StartDrag:      0x27,
  StopDrag:       0x28,
  WaitForFrame:   0x8A,
  WaitForFrame2:  0x8D,
};

/** Opcodes that have a UI16 length field + variable data following them */
export const HAS_LENGTH = new Set([
  0x81, 0x83, 0x87, 0x88, 0x8A, 0x8B, 0x8C, 0x8D, 0x8E, 0x8F,
  0x94, 0x96, 0x99, 0x9A, 0x9B, 0x9D, 0x9E, 0x9F,
]);

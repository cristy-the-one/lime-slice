// The pieces Open CASCADE 7.9.2 lacks, so this bridge builds on 7.9.2 and on 8.0.2.
// This file is Lime Slice (MIT). It calls the LGPL library; the notice is third_party/occt/NOTICE.md.
//
// Four shims, each used only where 8.0.2 warns or no longer compiles (docs/plan-occt-8.md, sections 4 and 5):
// failure_text, the handle-returning ConnectEdgesToWires, GC_MakeSegment2d, and the fault.cpp jump.
// The new side is behind OCC_VERSION_HEX >= 0x080000. Nothing here silences a warning.
//
// Two handle classes are named classes in 7.9.2 (DEFINE_HSEQUENCE / DEFINE_HARRAY1) and
// NCollection class templates only in 8.0.2, so a call written with the template does not
// compile on 7.9.2. ShapeSequence and PntHArray1 are those templates on 8.0.2 and the old
// classes on 7.9.2.

#pragma once

#include <Standard_Version.hxx>
#include <Standard_Failure.hxx>

#if OCC_VERSION_HEX >= 0x080000
#include <NCollection_HArray1.hxx>
#include <NCollection_HSequence.hxx>
#include <gp_Pnt.hxx>
#include <TopoDS_Shape.hxx>
#else
#include <TColgp_HArray1OfPnt.hxx>
#include <TopTools_HSequenceOfShape.hxx>
#endif

#include <ShapeAnalysis_FreeBounds.hxx>

#if OCC_VERSION_HEX >= 0x080000
#include <GC_MakeSegment2d.hxx>
#else
#include <GCE2d_MakeSegment.hxx>
#endif

#if !defined(_MSC_VER) && OCC_VERSION_HEX >= 0x080000
#include <csignal>

#include <OSD_SIGBUS.hxx>
#include <OSD_SIGILL.hxx>
#include <OSD_SIGSEGV.hxx>
#include <Standard_NumericError.hxx>
#endif

#if OCC_VERSION_HEX < 0x080000
using GC_MakeSegment2d = GCE2d_MakeSegment;
#endif

namespace lime_occt {

/// The failure's message. 8.0.2 deprecates GetMessageString() in favour of what(); 7.9.2 has no what().
inline const char* failure_text(const Standard_Failure& failure) {
#if OCC_VERSION_HEX >= 0x080000
    return failure.what();
#else
    return failure.GetMessageString();
#endif
}

#if OCC_VERSION_HEX >= 0x080000
using ShapeSequence = NCollection_HSequence<TopoDS_Shape>;
using PntHArray1 = NCollection_HArray1<gp_Pnt>;
#else
using ShapeSequence = TopTools_HSequenceOfShape;
using PntHArray1 = TColgp_HArray1OfPnt;
#endif

/// Connect free edges into wires. 8.0.2 returns the handle; 7.9.2 writes it to an out-parameter.
inline Handle(ShapeSequence) connect_edges_to_wires(const Handle(ShapeSequence)& edges, double toler, bool shared) {
#if OCC_VERSION_HEX >= 0x080000
    return ShapeAnalysis_FreeBounds::ConnectEdgesToWires(edges, toler, shared);
#else
    Handle(TopTools_HSequenceOfShape) edges_in = edges;
    Handle(TopTools_HSequenceOfShape) wires;
    ShapeAnalysis_FreeBounds::ConnectEdgesToWires(edges_in, toler, shared ? Standard_True : Standard_False, wires);
    return wires;
#endif
}

#if !defined(_MSC_VER)
/// Jump to the nearest OCC_CATCH_SIGNALS. 8.0.2 stores the signal in the handler and longjmps
/// (Standard_Failure is no longer a handle and has no Jump). 7.9.2 builds a failure and jumps it.
/// `jumping` stays set while the failure object is built, so a second fault during that allocation
/// does not re-enter, and is cleared before the jump, as fault.cpp did before this shim.
inline void abort_occt_signal(int signal, const char* message, bool& jumping) {
#if OCC_VERSION_HEX >= 0x080000
    switch (signal) {
        case SIGSEGV: {
            OSD_SIGSEGV failure(message);
            jumping = false;
            Standard_ErrorHandler::Abort(failure);
            break;
        }
        case SIGBUS: {
            OSD_SIGBUS failure(message);
            jumping = false;
            Standard_ErrorHandler::Abort(failure);
            break;
        }
        case SIGILL: {
            OSD_SIGILL failure(message);
            jumping = false;
            Standard_ErrorHandler::Abort(failure);
            break;
        }
        case SIGFPE: {
            Standard_NumericError failure(message);
            jumping = false;
            Standard_ErrorHandler::Abort(failure);
            break;
        }
        default: {
            OSD_SIGSEGV failure(message);
            jumping = false;
            Standard_ErrorHandler::Abort(failure);
            break;
        }
    }
#else
    (void)signal;
    const Handle(Standard_Failure) failure = Standard_Failure::NewInstance(message);
    jumping = false;
    failure->Jump();
#endif
}
#endif

}  // namespace lime_occt
